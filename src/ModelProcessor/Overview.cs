namespace ModelProcessor;

// Positions stay in double-precision project coordinates until a GLB gets its local origin.
// A line has C = -1. The same vertices can contribute to several materials.
// First identifies the start of an intact source primitive. Reconstructed patches
// have no source group and can be sampled again at the next level.
internal readonly record struct Face(int A, int B, int C, uint Color, int First = -1)
{
    public bool Line => C < 0;
}

internal sealed class Overview
{
    public readonly List<Point> Points = [];
    public readonly List<Face> Faces = [];
    public double Deviation { get; set; }

    public void Append(Overview mesh, Point offset = default, double[]? rotation = null)
    {
        int start = Points.Count;
        if (offset == default && rotation == null) Points.AddRange(mesh.Points);
        else foreach (var p in mesh.Points) Points.Add(Rigid.Apply(rotation,p) + offset);
        int offsetFaces = Faces.Count;
        foreach (var f in mesh.Faces)
            Faces.Add(new(f.A+start,f.B+start,f.Line ? -1 : f.C+start,f.Color,f.First < 0 ? -1 : f.First+offsetFaces));
        Deviation = Math.Max(Deviation,mesh.Deviation);
    }

    // Keep real triangles and CAD segments intact until a level exceeds its budget.
    public Overview Reduce(Bounds box, int budget)
    {
        if (Faces.Count <= budget) return this;
        int lines = Faces.Count(f=>f.Line);
        int lineBudget = lines == 0 ? 0 : lines == Faces.Count ? budget :
            Math.Clamp((int)((long)budget*lines/Faces.Count),1,budget-2);
        int surfaceBudget = budget-lineBudget;
        var result = new Overview { Deviation = Deviation };
        if (Faces.Count-lines <= surfaceBudget && surfaceBudget > 0)
            CopyDistributed(result,box,false,surfaceBudget);
        else if (surfaceBudget > 0)
        {
            var surface = new SurfaceSampler(this,box);
            var shell = surface.Build(surfaceBudget);
            if (shell.Faces.Count > 0) result.Append(shell);
            else CopyDistributed(result,box,false,surfaceBudget);
        }
        if (lineBudget > 0) CopyDistributed(result,box,true,lineBudget);
        return result;
    }

    // Cover the drawing spatially, retaining the longest real segment in each cell.
    // This also handles mesh islands thinner than a raster sample. Never invent a
    // diagonal between the two corners of a bounding volume.
    private void CopyDistributed(Overview result, Bounds box, bool lines, int budget)
    {
        var ids = new List<int>();
        for (int i = 0; i < Faces.Count; i++) if (Faces[i].Line == lines) ids.Add(i);
        if (ids.Count <= budget)
        {
            foreach (int i in ids) result.CopyFace(this,Faces[i]);
            return;
        }
        var size = box.Size;
        double step = Math.Max(1e-12,size[box.Axis]/Math.Sqrt(budget));
        var cells = new Dictionary<(int,int,int),(int id,double weight)>();
        for (;;)
        {
            cells.Clear();
            foreach (int i in ids)
            {
                var f = Faces[i];
                var c = (Points[f.A]+Points[f.B])*.5-box.Min;
                var key = ((int)(c.X/step),(int)(c.Y/step),(int)(c.Z/step));
                double w = Weight(f);
                if (!cells.TryGetValue(key,out var old) || old.weight < w) cells[key] = (i,w);
            }
            if (cells.Count <= budget) break;
            step *= 1.25;
        }
        var chosen = cells.Values.Select(x=>x.id).ToHashSet();
        foreach (int i in ids.OrderByDescending(i=>Weight(Faces[i])))
        {
            if (chosen.Count >= budget) break;
            chosen.Add(i);
        }
        foreach (int i in chosen) result.CopyFace(this,Faces[i]);
        result.Deviation = Math.Max(result.Deviation,Deviation+step);
    }

    private double Weight(Face f)
    {
        var a = Points[f.B] - Points[f.A];
        if (f.Line) return a.X*a.X + a.Y*a.Y + a.Z*a.Z;
        var b = Points[f.C] - Points[f.A];
        double x = a.Y*b.Z-a.Z*b.Y, y = a.Z*b.X-a.X*b.Z, z = a.X*b.Y-a.Y*b.X;
        return x*x+y*y+z*z;
    }

    public void CopyFace(Overview original, Face f, int first = -1)
    {
        int start = Points.Count;
        Points.Add(original.Points[f.A]);
        Points.Add(original.Points[f.B]);
        if (!f.Line) Points.Add(original.Points[f.C]);
        Faces.Add(new(start,start+1,f.Line ? -1 : start+2,f.Color,first));
    }

}
