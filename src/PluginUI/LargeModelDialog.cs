using System;
using System.Diagnostics;
using System.IO;
using System.Threading;
using System.Threading.Tasks;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Interop;
using Microsoft.Win32;

namespace GltfExporter.Shared
{
    // Linked into the WPF hosts. The capture and the processor remain independent of WPF.
    internal static class LargeModelDialog
    {
        public static string SelectProcessor()
        {
            var folder = Path.GetDirectoryName(typeof(StreamingExport).Assembly.Location);
            var tool = Path.Combine(folder, "ModelProcessor", "ModelProcessor.exe");
            if (File.Exists(tool)) return tool;
            var select = new OpenFileDialog
            {
                Title = "选择已发布的 ModelProcessor.exe（可运行 scripts/build-model-tools.ps1 生成）",
                Filter = "ModelProcessor|ModelProcessor.exe",
                CheckFileExists = true
            };
            return select.ShowDialog() == true ? select.FileName : null;
        }

        public static string SelectTarget(bool large, string name)
        {
            var save = new SaveFileDialog
            {
                Title = large ? "输入新数据集目录名" : "Export GLB",
                Filter = large ? "3D Tiles 目录 (*.tiles)|*.tiles" : "glTF Binary (*.glb)|*.glb",
                FileName = name + (large ? ".tiles" : ".glb"),
                OverwritePrompt = !large
            };
            return save.ShowDialog() == true ? save.FileName : null;
        }

        public static void EnableCaptureCancel(StreamingExport export)
        {
            export.BatchCompleted += _ =>
            {
                if (System.Windows.Input.Keyboard.IsKeyDown(System.Windows.Input.Key.Escape)) export.RequestCancel();
            };
        }

        public static void Build(IntPtr owner, StreamingExport export, string processor)
        {
            var status = new TextBlock
            {
                Text = $"已采集 {export.Parts} 批几何。" +
                    (export.Incremental ? $"复用 {export.ReusedParts} 批，其中断点恢复 {export.ResumedParts} 批。" : "") +
                    "正在检查分块、概览和索引…",
                TextWrapping = TextWrapping.Wrap
            };
            var progress = new ProgressBar { Height = 5, IsIndeterminate = true, Margin = new Thickness(0, 14, 0, 14) };
            var action = new Button { Content = "取消", MinWidth = 86, Height = 28, HorizontalAlignment = HorizontalAlignment.Right };
            var panel = new StackPanel { Margin = new Thickness(20) };
            panel.Children.Add(status);
            panel.Children.Add(progress);
            panel.Children.Add(action);
            var window = new Window
            {
                Title = "超大模型导出", Width = 430, SizeToContent = SizeToContent.Height,
                ResizeMode = ResizeMode.NoResize, WindowStartupLocation = WindowStartupLocation.CenterOwner,
                Content = panel
            };
            new WindowInteropHelper(window).Owner = owner;
            Exception failure = null;
            bool busy = true;
            using (var stop = new CancellationTokenSource())
            {
                void Cancel()
                {
                    stop.Cancel();
                    action.IsEnabled = false;
                    status.Text = export.Incremental ? "正在取消。已完成的批次将保留供下次导出使用。" : "正在取消并清理临时文件…";
                }
                window.Closing += (_, e) =>
                {
                    if (busy) { e.Cancel = true; Cancel(); }
                };
                action.Click += (_, e) =>
                {
                    if (busy) { Cancel(); return; }
                    try
                    {
                        // The preview console stays visible so the user can stop the loopback server.
                        Process.Start(new ProcessStartInfo("node",
                            $"\"scripts/serve-tiles.mjs\" \"{export.Target}\" 0 --open")
                        {
                            WorkingDirectory = Path.GetDirectoryName(processor),
                            UseShellExecute = false
                        })?.Dispose();
                        window.Close();
                    }
                    catch (Exception ex) { MessageBox.Show(window, ex.Message, "无法启动预览"); }
                };
                window.Loaded += async (_, e) =>
                {
                    try { await Task.Run(() => export.Complete(stop.Token)); }
                    catch (Exception ex) { failure = ex; }
                    busy = false;
                    if (failure != null || !File.Exists(Path.Combine(Path.GetDirectoryName(processor), "scripts", "serve-tiles.mjs")))
                    {
                        window.Close();
                        return;
                    }
                    status.Text = (export.Incremental ? $"已复用 {export.ReusedParts}/{export.Parts} 批。" +
                        (export.ReusedDataset ? "模型内容未变化，已复用完整分块。\n" : "\n") : "") +
                        "已生成 " + Path.Combine(export.Target, "tileset.json") +
                        "\n可关闭此窗口，或启动本机预览。关闭预览控制台即可停止服务。";
                    progress.IsIndeterminate = false;
                    progress.Value = 100;
                    action.IsEnabled = true;
                    action.Content = "启动预览";
                };
                window.ShowDialog();
            }
            if (failure != null) throw failure;
        }
    }
}
