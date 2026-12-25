using System;
using System.Diagnostics;
using System.IO;
using System.Reflection;
using System.Threading;
using Autodesk.AutoCAD.DatabaseServices;
using Autodesk.AutoCAD.Geometry;
using Autodesk.AutoCAD.Runtime;
using GltfExporter.Shared;

[assembly: CommandClass(typeof(CadExportTest))]

// Run only inside an isolated AutoCAD Core Console. Never save or modify the input drawing.
public class CadExportTest
{
    static string Setting(string name) => Environment.GetEnvironmentVariable("GLB_TEST_" + name);

    static void MakeBlocks(Database db, string kind)
    {
        db.Insunits = UnitsValue.Meters;
        using (var tr = db.TransactionManager.StartTransaction())
        {
            void Add(BlockTableRecord target, Entity item)
            {
                target.AppendEntity(item);
                tr.AddNewlyCreatedDBObject(item, true);
            }
            var table = (BlockTable)tr.GetObject(db.BlockTableId, OpenMode.ForWrite);
            var model = (BlockTableRecord)tr.GetObject(table[BlockTableRecord.ModelSpace], OpenMode.ForWrite);
            var def = new BlockTableRecord { Name = "Valve" };
            table.Add(def);
            tr.AddNewlyCreatedDBObject(def, true);
            var ring = new Circle(Point3d.Origin, Vector3d.ZAxis, 2);
            ring.ColorIndex = 0; // ByBlock, the two insertion colours must remain distinct.
            Add(def, ring);
            bool modules = kind != "blocks";
            if (modules) Add(def, new Line(Point3d.Origin, new Point3d(1, 1, 0)));
            bool nested = kind == "nested-modules";
            if (nested)
            {
                var assembly = new BlockTableRecord { Name = "ValvePair" };
                table.Add(assembly);
                tr.AddNewlyCreatedDBObject(assembly, true);
                Add(assembly, new BlockReference(Point3d.Origin,def.ObjectId) { ColorIndex = 0 });
                Add(assembly, new BlockReference(new Point3d(0,6,0),def.ObjectId) { ColorIndex = 0, Rotation = Math.PI/4 });
                def = assembly;
                Add(model, new Line(new Point3d(-4,-4,0),new Point3d(164,-4,0)));
            }
            int count = modules ? 16 : 12000;
            for (int i = 0; i < count; i++)
            {
                var br = new BlockReference(new Point3d(5*(i%120), 5*(i/120), 0), def.ObjectId);
                br.ColorIndex = (short)(modules ? (kind == "mixed-modules" && i == count-1 ? 3 : 1) : 1 + 2*(i%2));
                if (!modules) br.Rotation = (i%4) * Math.PI / 2;
                if (nested)
                {
                    br.Position = new Point3d(12*(i%8), 22*(i/8), 0);
                    br.Rotation = (i%4)*Math.PI/2;
                    br.ColorIndex = (short)(i < count/2 ? 1 : 3);
                }
                Add(model, br);
            }
            tr.Commit();
        }
    }

    [CommandMethod("BENCHTILES")]
    public void Run()
    {
        var dest = Setting("DEST");
        var log = dest + ".txt";
        var original = HostApplicationServices.WorkingDatabase;
        try
        {
            var file = Setting("DWG");
            bool synthetic = file == "blocks" || file == "modules" || file == "mixed-modules" || file == "nested-modules";
            using (var db = new Database(synthetic, true))
            {
                if (!synthetic)
                {
                    db.ReadDwgFile(file, FileOpenMode.OpenForReadAndAllShare, false, "");
                    db.CloseInput(true);
                }
                HostApplicationServices.WorkingDatabase = db;
                try
                {
                    if (synthetic) MakeBlocks(db, file);
                    db.Facetres = Math.Max(2, db.Facetres);
                    var dir = Path.GetDirectoryName(typeof(CadExportTest).Assembly.Location);
                    var context = Assembly.LoadFrom(Path.Combine(dir, "AutoCadGltfExporter.dll"))
                        .GetType("AutoCadGltfExporter.Export.DwgExportContext", true);
                    var options = new ExportOptions
                    {
                        IncludeProperties = Setting("PROPS") != "0",
                        EnableDraco = Setting("DRACO") == "1"
                    };
                    var timer = Stopwatch.StartNew();
                    if (Setting("MODE") == "incremental")
                    {
                        IncrementalTest.Run(dir, Setting("PROCESSOR"), file + "\n" + db.FingerprintGuid,
                            options, int.Parse(Setting("LIMIT")), job =>
                            {
                                var item = Activator.CreateInstance(context, db, options, null, job);
                                try { context.GetMethod("Run").Invoke(item, null); }
                                catch (TargetInvocationException) when (job.CancellationRequested)
                                { throw new OperationCanceledException(); }
                            }, () =>
                            {
                                using (var tr = db.TransactionManager.StartTransaction())
                                {
                                    var table = (BlockTable)tr.GetObject(db.BlockTableId, OpenMode.ForRead);
                                    var model = (BlockTableRecord)tr.GetObject(table[BlockTableRecord.ModelSpace], OpenMode.ForRead);
                                    foreach (ObjectId id in model)
                                    {
                                        var entity = tr.GetObject(id, OpenMode.ForRead) as Entity;
                                        if (entity == null || !entity.Visible || !(synthetic ? entity is BlockReference : entity is Line)) continue;
                                        if (((LayerTableRecord)tr.GetObject(entity.LayerId, OpenMode.ForRead)).IsLocked) continue;
                                        string handle = entity.Handle.ToString();
                                        entity.UpgradeOpen();
                                        entity.TransformBy(Matrix3d.Displacement(new Vector3d(1, 0, 0)));
                                        tr.Commit();
                                        return handle;
                                    }
                                    throw new InvalidOperationException("No editable line");
                                }
                            }, int.Parse(Setting("TRIALS")));
                    }
                    else if (Setting("MODE") == "single")
                    {
                        var obj = Activator.CreateInstance(context, db, options, null);
                        context.GetMethod("Run").Invoke(obj, null);
                        context.GetMethod("WriteGlb").Invoke(obj, new object[] { dest + ".glb" });
                        Record(log, timer, new FileInfo(dest + ".glb").Length);
                    }
                    else Stream(context, db, options, dest, log, timer);
                }
                finally { HostApplicationServices.WorkingDatabase = original; }
            }
            File.AppendAllText(log, "PASS");
        }
        catch (System.Exception ex) { File.AppendAllText(log, ex.ToString()); }
    }

    static void Stream(Type context, Database db, ExportOptions options, string dest, string log, Stopwatch timer)
    {
        using (var stream = new StreamingExport(dest, Setting("PROCESSOR")))
        {
            var obj = Activator.CreateInstance(context, db, options, null, stream);
            context.GetMethod("Run").Invoke(obj, null);
            Record(log, timer, stream.Bytes);
            stream.Complete(CancellationToken.None);
        }
    }

    static void Record(string log, Stopwatch timer, long bytes)
    {
        File.WriteAllText(log, $"{timer.ElapsedMilliseconds},{Process.GetCurrentProcess().PeakWorkingSet64},{bytes}\n");
    }
}
