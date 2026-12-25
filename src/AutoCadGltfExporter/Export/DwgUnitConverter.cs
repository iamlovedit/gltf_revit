using Autodesk.AutoCAD.DatabaseServices;
using Autodesk.AutoCAD.Geometry;

namespace AutoCadGltfExporter.Export
{
    // Maps DWG drawing units (INSUNITS) to meters and rotates AutoCAD's
    // Z-up world to glTF's Y-up: (x, y, z) -> (x, z, -y) * unit-factor.
    internal static class DwgUnitConverter
    {
        public static double UnitFactorToMeters(UnitsValue u)
        {
            switch (u)
            {
                case UnitsValue.Millimeters: return 0.001;
                case UnitsValue.Centimeters: return 0.01;
                case UnitsValue.Decimeters:  return 0.1;
                case UnitsValue.Meters:      return 1.0;
                case UnitsValue.Kilometers:  return 1000.0;
                case UnitsValue.Inches:      return 0.0254;
                case UnitsValue.Feet:        return 0.3048;
                case UnitsValue.Yards:       return 0.9144;
                case UnitsValue.Miles:       return 1609.344;
                case UnitsValue.MicroInches: return 0.0254e-6;
                case UnitsValue.Mils:        return 0.0254e-3;
                case UnitsValue.Angstroms:   return 1e-10;
                case UnitsValue.Nanometers:  return 1e-9;
                case UnitsValue.Microns:     return 1e-6;
                case UnitsValue.Hectometers: return 100.0;
                case UnitsValue.Gigameters:  return 1e9;
                case UnitsValue.Astronomical: return 1.495978707e11;
                case UnitsValue.LightYears:  return 9.4607304725808e15;
                case UnitsValue.Parsecs:     return 3.0856775814913673e16;
                case UnitsValue.Undefined:
                default: return 1.0;
            }
        }

        public static void ToGltfPoint(Point3d p, double scale, out float x, out float y, out float z)
        {
            x = (float)(p.X * scale);
            y = (float)(p.Z * scale);
            z = (float)(-p.Y * scale);
        }

        public static void ToGltfNormal(Vector3d n, out float x, out float y, out float z)
        {
            x = (float)n.X;
            y = (float)n.Z;
            z = (float)(-n.Y);
        }

        // Convert an AutoCAD 4x4 transform into a column-major float[16] suitable
        // for GltfNode.Matrix, accounting for axis swap (Z-up -> Y-up) and the
        // unit scale factor.
        public static float[] ToGltfMatrix(Matrix3d m, double scale)
        {
            return System.Array.ConvertAll(InstanceMatrix(m, scale), v => (float)v);
        }

        public static double[] InstanceMatrix(Matrix3d m, double scale)
        {
            // Template vertices are already in meters and Y-up. For S(x,y,z) =
            // (x,z,-y), the instance basis is S * M * S^-1. Only translation
            // needs the drawing-unit scale. Each row below is one glTF column.
            return new double[]
            {
                m[0, 0],  m[2, 0], -m[1, 0], 0f,
                m[0, 2],  m[2, 2], -m[1, 2], 0f,
                -m[0, 1], -m[2, 1], m[1, 1], 0f,
                (m[0, 3] * scale), (m[2, 3] * scale), (-m[1, 3] * scale), 1f
            };
        }
    }
}
