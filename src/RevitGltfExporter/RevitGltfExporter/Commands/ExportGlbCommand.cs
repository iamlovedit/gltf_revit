using System;
using System.Windows.Interop;
using Autodesk.Revit.Attributes;
using Autodesk.Revit.DB;
using Autodesk.Revit.UI;
using GltfExporter.Shared;
using RevitGltfExporter.Adapters;
using RevitGltfExporter.Core;
using RevitGltfExporter.UI;

namespace RevitGltfExporter.Commands
{
    [Transaction(TransactionMode.ReadOnly)]
    [Regeneration(RegenerationOption.Manual)]
    public class ExportGlbCommand : IExternalCommand
    {
        public Result Execute(ExternalCommandData data, ref string message, ElementSet elements)
        {
            var uiDoc = data.Application.ActiveUIDocument;
            if (uiDoc?.Document == null)
            {
                message = "No active document.";
                return Result.Failed;
            }

            var doc = uiDoc.Document;
            var view = doc.ActiveView as View3D;
            if (view == null)
            {
                TaskDialog.Show("Export GLB", "Please switch to a 3D view before exporting.");
                return Result.Cancelled;
            }

            var options = new ExportOptions
            {
                EnableDraco = false,
                DracoCompressionLevel = 7,
                IncludeProperties = true
            };

            var optionsWindow = new ExportOptionsWindow(options);
            new WindowInteropHelper(optionsWindow).Owner = data.Application.MainWindowHandle;
            if (optionsWindow.ShowDialog() != true)
            {
                return Result.Cancelled;
            }

            var processor = options.LargeModel ? LargeModelDialog.SelectProcessor() : null;
            if (options.LargeModel && processor == null) return Result.Cancelled;
            var outputPath = LargeModelDialog.SelectTarget(options.LargeModel, doc.Title ?? "model");
            if (outputPath == null) return Result.Cancelled;

            try
            {
                var result = "Exported to " + outputPath;
                string identity = null;
                if (options.Incremental && !string.IsNullOrWhiteSpace(doc.PathName))
                    identity = string.Join("\n", "Revit", RevitApiVersion.Current, doc.PathName.ToUpperInvariant(),
                        doc.ProjectInformation?.UniqueId, view.UniqueId);
                using (var stream = options.LargeModel ? new StreamingExport(outputPath, processor, identity, options) : null)
                {
                    if (stream != null) LargeModelDialog.EnableCaptureCancel(stream);
                    result += Capture(view, options, outputPath, stream);
                    if (stream != null) LargeModelDialog.Build(data.Application.MainWindowHandle, stream, processor);
                }
                TaskDialog.Show("Export GLB", result);
                return Result.Succeeded;
            }
            catch (OperationCanceledException) { return Result.Cancelled; }
            catch (Autodesk.Revit.Exceptions.OperationCanceledException) { return Result.Cancelled; }
            catch (Exception ex)
            {
                message = ex.Message;
                TaskDialog.Show("Export GLB", "Failed: " + ex);
                return Result.Failed;
            }
        }

        // Keep the API callback and all Autodesk objects on the host thread. The
        // independent processor is started only after this method returns.
        public static string Capture(View3D view, ExportOptions options, string outputPath, StreamingExport stream)
        {
            var doc = view.Document;
            using (var properties = options.IncludeProperties ? new RevitPropertyCollector() : null)
            {
                var writer = stream == null ? null : new RevitBatchWriter(stream, options, RevitApiVersion.Current);
                var context = new RevitExportContext(doc, properties, writer);
                using (var exporter = new CustomExporter(doc, context)
                {
                    IncludeGeometricObjects = true,
                    ShouldStopOnError = options.LargeModel
                })
                {
#if REVIT2019
                    exporter.Export(view);
#else
                    exporter.Export((View)view);
#endif
                }
                if (stream == null)
                {
                    new RevitExportWriter().Write(context.Elements, context.Materials, options,
                        RevitApiVersion.Current, outputPath);
                }
                else
                {
                    if (stream.CancellationRequested) throw new OperationCanceledException();
                    writer.Flush();
                }

                if (properties != null && properties.ConversionFailures > 0)
                    return "\nSkipped " + properties.ConversionFailures + " parameters due to unit conversion errors.\n"
                        + properties.FirstFailure;
            }
            return string.Empty;
        }
    }
}
