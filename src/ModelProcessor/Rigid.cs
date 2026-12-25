namespace ModelProcessor;

// Column-major, Y-up, double precision. Only proper orthonormal bases can be
// inverted by transposition. Mirrors and scaled copies stay independent.
internal static class Rigid
{
    private static readonly double[] Identity = [1,0,0, 0,1,0, 0,0,1];

    public static bool Valid(double[] r)
    {
        if (r.Length != 9 || !r.All(double.IsFinite)) return false;
        for (int c = 0; c < 9; c += 3)
            for (int j = 0; j <= c; j += 3)
                if (Math.Abs(r[c]*r[j]+r[c+1]*r[j+1]+r[c+2]*r[j+2] - (c == j ? 1 : 0)) > 1e-12)
                    return false;
        return r[0]*(r[4]*r[8]-r[5]*r[7]) - r[3]*(r[1]*r[8]-r[2]*r[7]) +
            r[6]*(r[1]*r[5]-r[2]*r[4]) > 0;
    }

    public static Point Apply(double[]? r, Point p) => r == null ? p : new(
        p.X*r[0] + p.Y*r[3] + p.Z*r[6],
        p.X*r[1] + p.Y*r[4] + p.Z*r[7],
        p.X*r[2] + p.Y*r[5] + p.Z*r[8]);

    public static double[]? Relative(double[]? basis, double[]? placed)
    {
        var a = basis ?? Identity;
        var b = placed ?? Identity;
        if (a.AsSpan().SequenceEqual(b)) return null;
        var result = new double[9];
        for (int c = 0; c < 3; c++)
            for (int i = 0; i < 3; i++)
                for (int k = 0; k < 9; k += 3)
                    result[c*3+i] += b[k+i]*a[k+c];
        return result;
    }
}
