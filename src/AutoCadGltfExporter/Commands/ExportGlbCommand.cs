using System;
using System.Windows.Interop;
using Autodesk.AutoCAD.ApplicationServices;
using Autodesk.AutoCAD.DatabaseServices;
using Autodesk.AutoCAD.EditorInput;
using Autodesk.AutoCAD.Runtime;
using AutoCadGltfExporter.Export;
using AutoCadGltfExporter.UI;
using GltfExporter.Shared;
using AcadApp = Autodesk.AutoCAD.ApplicationServices.Application;

namespace AutoCadGltfExporter.Commands
{
    public class ExportGlbCommand
    {
        [CommandMethod("EXPORTGLB", CommandFlags.Modal)]
        public void ExportGlb()
        {
            var doc = AcadApp.DocumentManager.MdiActiveDocument;
            if (doc == null)
            {
                return;
            }

            var ed = doc.Editor;
            var db = doc.Database;

            var options = new ExportOptions
            {
                EnableDraco = false,
                DracoCompressionLevel = 7,
                IncludeProperties = true
            };

            var optionsWindow = new ExportOptionsWindow(options);
            new WindowInteropHelper(optionsWindow).Owner = AcadApp.MainWindow.Handle;
            if (optionsWindow.ShowDialog() != true)
            {
                ed.WriteMessage("\nExport cancelled.\n");
                return;
            }

            var processor = options.LargeModel ? LargeModelDialog.SelectProcessor() : null;
            if (options.LargeModel && processor == null) return;
            var name = System.IO.Path.GetFileNameWithoutExtension(doc.Name ?? "model");
            var outputPath = LargeModelDialog.SelectTarget(options.LargeModel, name);
            if (outputPath == null) return;

            try
            {
                string identity = null;
                if (options.Incremental && !string.IsNullOrWhiteSpace(db.Filename))
                    identity = string.Join("\n", "AutoCAD", typeof(Database).Assembly.GetName().Version.ToString(),
                        db.Filename.ToUpperInvariant(), db.FingerprintGuid.ToString());
                using (var stream = options.LargeModel ? new StreamingExport(outputPath, processor, identity, options) : null)
                {
                    if (stream != null) LargeModelDialog.EnableCaptureCancel(stream);
                    using (doc.LockDocument())
                    {
                        var prevFacetRes = db.Facetres;
                        try
                        {
                            db.Facetres = Math.Max(prevFacetRes, 2.0);
                            var context = new DwgExportContext(db, options, ed, stream);
                            context.Run();
                            if (stream == null) context.WriteGlb(outputPath);
                        }
                        finally { db.Facetres = prevFacetRes; }
                    }
                    if (stream != null) LargeModelDialog.Build(AcadApp.MainWindow.Handle, stream, processor);
                }
                ed.WriteMessage("\nExported to {0}\n", outputPath);
            }
            catch (OperationCanceledException)
            {
                ed.WriteMessage("\nExport cancelled.\n");
            }
            catch (System.Exception ex)
            {
                ed.WriteMessage("\nExport failed: {0}\n", ex);
            }
        }
    }
}
