using System;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Threading;
using Autodesk.Revit.DB;
using Autodesk.Revit.DB.Events;
using Autodesk.Revit.UI;
using GltfExporter.Shared;
using RevitGltfExporter.Commands;

// Loaded only by the benchmark journal, alongside a disposable copy of the sample.
public sealed class RevitHostTest : IExternalApplication
{
    private static readonly string Root = Path.GetDirectoryName(typeof(RevitHostTest).Assembly.Location);
    private static void Log(string line) => File.AppendAllText(Path.Combine(Root, "result.txt"), line + Environment.NewLine);

    public Result OnStartup(UIControlledApplication app)
    {
        app.ControlledApplication.ApplicationInitialized += Run;
        return Result.Succeeded;
    }

    public Result OnShutdown(UIControlledApplication app) => Result.Succeeded;

    private static View3D PlaceLinks(Document doc, string source)
    {
        using (var tx = new Transaction(doc, "Temporary linked buildings"))
        {
            tx.Start();
            var type = RevitLinkType.Create(doc, ModelPathUtils.ConvertUserVisiblePathToModelPath(source), new RevitLinkOptions(false));
            RevitLinkInstance.Create(doc, type.ElementId);
            var second = RevitLinkInstance.Create(doc, type.ElementId);
            if (File.Exists(Path.Combine(Root,"rotate")))
                ElementTransformUtils.RotateElement(doc, second.Id, Line.CreateBound(XYZ.Zero,XYZ.BasisZ), Math.PI/2);
            ElementTransformUtils.MoveElement(doc, second.Id, new XYZ(350, 0, 0));
            var views = new FilteredElementCollector(doc).OfClass(typeof(ViewFamilyType)).Cast<ViewFamilyType>();
            var view = View3D.CreateIsometric(doc, views.First(v => v.ViewFamily == ViewFamily.ThreeDimensional).Id);
            tx.Commit();
            return view;
        }
    }

    private static void Run(object sender, ApplicationInitializedEventArgs args)
    {
        try
        {
            var app = (Autodesk.Revit.ApplicationServices.Application)sender;
            var sample = Path.Combine(Root, "sample.rvt");
            var links = File.Exists(Path.Combine(Root, "links"));
            var doc = links ? app.NewProjectDocument(UnitSystem.Metric) : app.OpenDocumentFile(sample);
            try
            {
                var view = links ? PlaceLinks(doc, sample) :
                    new FilteredElementCollector(doc).OfClass(typeof(View3D)).Cast<View3D>()
                        .First(v => !v.IsTemplate && !v.IsPerspective);
                var large = File.Exists(Path.Combine(Root, "stream"));
                var opts = new ExportOptions { LargeModel = large, EnableDraco = File.Exists(Path.Combine(Root, "draco")) };
                var target = Path.Combine(Root, large ? "model.tiles" : "model.glb");
                var cli = File.ReadAllText(Path.Combine(Root, "processor.txt")).Trim();
                if (File.Exists(Path.Combine(Root, "incremental")))
                {
                    var settings = File.ReadAllLines(Path.Combine(Root, "incremental"));
                    Log(view.Name);
                    IncrementalTest.Run(Root, cli, doc.PathName + "\n" + view.UniqueId, opts, int.Parse(settings[0]),
                        job =>
                        {
                            try { ExportGlbCommand.Capture(view, opts, job.Target, job); }
                            catch (Autodesk.Revit.Exceptions.OperationCanceledException) when (job.CancellationRequested)
                            { throw new OperationCanceledException(); }
                        }, () =>
                        {
                            var element = new FilteredElementCollector(doc, view.Id)
                                .OfClass(typeof(FamilyInstance)).Cast<FamilyInstance>()
                                .First(x => x.get_Parameter(BuiltInParameter.ALL_MODEL_INSTANCE_COMMENTS)?.IsReadOnly == false);
                            using (var transaction = new Transaction(doc, "Benchmark comment"))
                            {
                                transaction.Start();
                                element.get_Parameter(BuiltInParameter.ALL_MODEL_INSTANCE_COMMENTS).Set("Incremental benchmark");
                                transaction.Commit();
                            }
                            return element.Id.IntegerValue.ToString();
                        }, int.Parse(settings[1]));
                    Log("PASS");
                    return;
                }
                var clock = Stopwatch.StartNew();
                using (var job = large ? new StreamingExport(target, cli) : null)
                {
                    var warning = ExportGlbCommand.Capture(view, opts, target, job);
                    clock.Stop();
                    var bytes = large ? job.Bytes : new FileInfo(target).Length;
                    Log($"{clock.ElapsedMilliseconds},{Process.GetCurrentProcess().PeakWorkingSet64},{bytes}");
                    Log(view.Name + warning);
                    if (large)
                    {
                        // Keep a benchmark-only copy for comparing source vertices. Exclude it from capture timing.
                        var copy = Directory.CreateDirectory(Path.Combine(Root, "inputs"));
                        foreach (var part in Directory.GetFiles(job.InputDirectory))
                            File.Copy(part, Path.Combine(copy.FullName, Path.GetFileName(part)));
                        job.Complete(CancellationToken.None);
                    }
                }
            }
            finally { doc.Close(false); }
            Log("PASS");
        }
        catch (Exception ex) { Log(ex.ToString()); }
    }
}
