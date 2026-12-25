namespace ModelProcessor;

// Build an exterior mesh in three orthogonal projections. Each triangle uses its
// dominant projection, retaining both depth extrema. Reconstruct connected patches
// on the source plane, never joining points across a void or a depth discontinuity.
internal sealed class SurfaceSampler(Overview input, Bounds bounds)
{
    private readonly record struct Plane(double Du,double Dv,double D0,uint Color)
    {
        public double Depth(double u,double v) => D0 + u*Du + v*Dv;
    }

    private sealed class Grid
    {
        private readonly int axis, u, v, width, height;
        private readonly Point min, size;
        private readonly double du, dv;
        private readonly Plane[] planes;
        private readonly int[] front, back;
        private readonly bool[] visited;

        public Grid(int axis,Bounds box,double step,Plane[] planes)
        {
            this.axis = axis;
            this.planes = planes;
            u = (axis+1)%3;
            v = (axis+2)%3;
            min = box.Min;
            size = box.Size;
            width = Math.Max(1,(int)Math.Round(size[u]/step));
            height = Math.Max(1,(int)Math.Round(size[v]/step));
            du = size[u]/width;
            dv = size[v]/height;
            front = new int[width*height];
            back = new int[width*height];
            visited = new bool[width*height];
        }

        public void Raster(int id, Point a, Point b, Point c, uint color)
        {
            if (du <= 0 || dv <= 0) return;
            a -= min;
            b -= min;
            c -= min;
            double x = a[u]/du, y = a[v]/dv;
            double bx = b[u]/du, by = b[v]/dv, cx = c[u]/du, cy = c[v]/dv;
            int left = Math.Max(0,(int)Math.Ceiling(Math.Min(x,Math.Min(bx,cx))-.5));
            int right = Math.Min(width-1,(int)Math.Floor(Math.Max(x,Math.Max(bx,cx))-.5));
            int top = Math.Max(0,(int)Math.Ceiling(Math.Min(y,Math.Min(by,cy))-.5));
            int bottom = Math.Min(height-1,(int)Math.Floor(Math.Max(y,Math.Max(by,cy))-.5));
            if (left > right || top > bottom) return;
            bx -= x; by -= y; cx -= x; cy -= y;
            double det = bx*cy-by*cx;
            if (Math.Abs(det) < 1e-12) return;
            double first = (b[axis]-a[axis])/det, second = (c[axis]-a[axis])/det;
            double dx = first*cy-second*by, dy = second*bx-first*cx;
            var plane = new Plane(dx,dy,a[axis]-dx*x-dy*y,color);
            planes[id] = plane;
            for (int j = top; j <= bottom; j++)
            for (int i = left; i <= right; i++)
            {
                double px = i+.5-x, py = j+.5-y;
                double s = (px*cy-py*cx)/det, t = (py*bx-px*by)/det;
                if (s < -1e-8 || t < -1e-8 || s+t > 1.00000001) continue;
                int cell = j*width+i;
                double d = plane.Depth(i+.5,j+.5);
                if (front[cell] == 0 || d > planes[front[cell]].Depth(i+.5,j+.5)) front[cell] = id;
                if (back[cell] == 0 || d < planes[back[cell]].Depth(i+.5,j+.5)) back[cell] = id;
            }
        }

        private Point Corner(Plane plane,int x,int y)
        {
            double a = du*x,b = dv*y,d = Math.Clamp(plane.Depth(x,y),0,size[axis]);
            return min + (axis switch { 0=>new Point(d,a,b), 1=>new Point(b,d,a), _=>new Point(a,b,d) });
        }

        public void MarkVisible(List<Face> faces, bool[] visible)
        {
            void Mark(int id)
            {
                if (id != 0 && faces[id-1].First >= 0) visible[faces[id-1].First] = true;
            }
            for (int i = 0; i < front.Length; i++)
            {
                Mark(front[i]);
                Mark(back[i]);
            }
        }

        // Greedily coalesce coplanar samples. Boundary cells remain independent, so a
        // pitched roof keeps its slope and a courtyard stays open from above.
        public void Emit(Overview output, int limit, double tolerance)
        {
            for (int side = 0; side < 2; side++)
            {
                int[] ids = side == 0 ? front : back;
                Array.Clear(visited);
                bool Available(int index) => !visited[index] && ids[index] != 0 &&
                    (side == 0 || front[index] != back[index]);
                for (int j = 0; j < height; j++)
                for (int i = 0; i < width; i++)
                {
                    int index = j*width+i;
                    if (!Available(index)) continue;
                    var plane = planes[ids[index]];
                    bool Matches(int x,int y)
                    {
                        int at = y*width+x;
                        if (!Available(at)) return false;
                        var other = planes[ids[at]];
                        return plane.Color == other.Color &&
                            Math.Abs(plane.Du-other.Du)+Math.Abs(plane.Dv-other.Dv) <= tolerance &&
                            Math.Abs(plane.Depth(x+.5,y+.5)-other.Depth(x+.5,y+.5)) <= tolerance;
                    }
                    int right = i+1, bottom = j+1;
                    while (right < width && Matches(right,j)) right++;
                    while (bottom < height)
                    {
                        int x = i;
                        while (x < right && Matches(x,bottom)) x++;
                        if (x < right) break;
                        bottom++;
                    }
                    for (int y = j; y < bottom; y++) Array.Fill(visited,true,y*width+i,right-i);
                    int k = output.Points.Count;
                    output.Points.Add(Corner(plane,i,j));
                    output.Points.Add(Corner(plane,right,j));
                    output.Points.Add(Corner(plane,right,bottom));
                    output.Points.Add(Corner(plane,i,bottom));
                    if (side == 0)
                    {
                        output.Faces.Add(new(k,k+1,k+2,plane.Color));
                        output.Faces.Add(new(k,k+2,k+3,plane.Color));
                    }
                    else
                    {
                        output.Faces.Add(new(k,k+2,k+1,plane.Color));
                        output.Faces.Add(new(k,k+3,k+2,plane.Color));
                    }
                    if (output.Faces.Count > limit) return;
                }
            }
        }
    }

    // If removing hidden primitives alone is enough, keep the complete geometry of
    // each visible primitive, including its sides as seen from oblique directions.
    private Overview? Exterior(Grid[] grids, int budget, double step)
    {
        if (!input.Faces.Any(f=>!f.Line && f.First >= 0)) return null;
        var visible = new bool[input.Faces.Count];
        foreach (var grid in grids) grid.MarkVisible(input.Faces,visible);
        int count = 0;
        foreach (var f in input.Faces)
            if (!f.Line && (f.First < 0 || visible[f.First]) && ++count > budget) return null;
        if (count == 0) return null;
        var result = new Overview { Deviation = input.Deviation + step };
        int group = -1;
        for (int i = 0; i < input.Faces.Count; i++)
        {
            var f = input.Faces[i];
            if (f.Line || f.First >= 0 && !visible[f.First]) continue;
            if (i == f.First) group = result.Faces.Count;
            result.CopyFace(input,f,f.First < 0 ? -1 : group);
        }
        return result;
    }

    // A thin mast can miss every sample but still define the skyline. Use any
    // remaining budget for complete source primitives outside the sampled extent.
    private Overview PreserveExtents(Overview mesh, int budget, double step)
    {
        if (mesh.Points.Count == 0 || mesh.Faces.Count >= budget) return mesh;
        var covered = new Bounds(mesh.Points[0],mesh.Points[0]);
        foreach (var p in mesh.Points) covered = covered.Union(new(p,p));
        var missing = new HashSet<int>();
        for (int axis = 0; axis < 3; axis++)
        {
            if (covered.Min[axis]-bounds.Min[axis] <= step && bounds.Max[axis]-covered.Max[axis] <= step) continue;
            double low = covered.Min[axis]-step, high = covered.Max[axis]+step;
            int left = -1, right = -1;
            foreach (var f in input.Faces)
            {
                if (f.Line || f.First < 0) continue;
                double x = input.Points[f.A][axis], y = input.Points[f.B][axis], z = input.Points[f.C][axis];
                double min = Math.Min(x,Math.Min(y,z)), max = Math.Max(x,Math.Max(y,z));
                if (min < low) { low = min; left = f.First; }
                if (max > high) { high = max; right = f.First; }
            }
            if (left >= 0) missing.Add(left);
            if (right >= 0) missing.Add(right);
        }
        foreach (int first in missing)
        {
            int end = first, start = mesh.Faces.Count;
            while (end < input.Faces.Count && input.Faces[end].First == first) end++;
            if (start+end-first > budget) continue;
            for (int i = first; i < end; i++) mesh.CopyFace(input,input.Faces[i],start);
        }
        return mesh;
    }

    public Overview Build(int budget)
    {
        double extent = bounds.Size[bounds.Axis];
        if (extent < 1e-12) return new Overview();
        var planes = new Plane[input.Faces.Count+1];
        int initial = Math.Min(320,(int)Math.Ceiling(Math.Sqrt(budget)*2.5));
        int resolution = initial;
        while (resolution > 0)
        {
            double step = extent/resolution;
            Grid[] grids = [new(0,bounds,step,planes),new(1,bounds,step,planes),new(2,bounds,step,planes)];
            for (int i = 0; i < input.Faces.Count; i++)
            {
                var f = input.Faces[i];
                if (f.Line) continue;
                var a = input.Points[f.A];
                var b = input.Points[f.B];
                var c = input.Points[f.C];
                var s = b-a;
                var t = c-a;
                double x = Math.Abs(s.Y*t.Z-s.Z*t.Y),y = Math.Abs(s.Z*t.X-s.X*t.Z),z = Math.Abs(s.X*t.Y-s.Y*t.X);
                int axis = x >= Math.Max(y,z) ? 0 : y >= z ? 1 : 2;
                grids[axis].Raster(i+1,a,b,c,f.Color);
            }
            if (resolution == initial && Exterior(grids,budget,step) is { } exterior)
                return PreserveExtents(exterior,budget,step);
            var mesh = new Overview { Deviation = input.Deviation + step };
            foreach (var grid in grids)
            {
                grid.Emit(mesh,budget,step*.04);
                if (mesh.Faces.Count > budget) break;
            }
            if (mesh.Faces.Count <= budget) return PreserveExtents(mesh,budget,step);
            resolution = (int)(resolution*.72);
        }
        return new Overview();
    }
}
