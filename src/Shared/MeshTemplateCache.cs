using System;
using System.Collections.Generic;

namespace GltfExporter.Shared
{
    // Lists become read-only once submitted. Only a batch's distinct primitives are retained.
    public sealed class MeshPart
    {
        public readonly int Mode;
        public readonly int Material;
        public readonly List<float> Positions;
        public readonly List<float> Normals;
        public readonly List<float> Uvs;
        public readonly List<int> Indices;

        public MeshPart(int mode, int material, List<float> positions, List<float> normals,
            List<float> uvs, List<int> indices)
        {
            Mode = mode;
            Material = material;
            Positions = positions;
            Normals = normals;
            Uvs = uvs;
            Indices = indices;
        }

        public long Bytes => 4L * (Positions.Count + Normals.Count + (Uvs?.Count ?? 0) + Indices.Count);
    }

    public sealed class MeshTemplateCache
    {
        private readonly Dictionary<List<MeshPart>, int> _templates =
            new Dictionary<List<MeshPart>, int>(new GeometryComparer());

        public long Bytes { get; private set; }

        public int GetOrAdd(List<MeshPart> geometry, Func<int> emit)
        {
            if (_templates.TryGetValue(geometry, out var index)) return index;
            index = emit();
            _templates.Add(geometry, index);
            foreach (var part in geometry) Bytes += part.Bytes;
            return index;
        }

        // A hash only narrows the candidates. Always compare the complete decoded geometry
        // including part boundaries, material slots, UV seams and winding before reusing a mesh.
        private sealed class GeometryComparer : IEqualityComparer<List<MeshPart>>
        {
            private static bool Same<T>(List<T> a, List<T> b) where T : IEquatable<T>
            {
                if (ReferenceEquals(a, b)) return true;
                if (a == null || b == null || a.Count != b.Count) return false;
                for (int i = 0; i < a.Count; i++)
                    if (!a[i].Equals(b[i])) return false;
                return true;
            }

            public bool Equals(List<MeshPart> a, List<MeshPart> b)
            {
                if (a.Count != b.Count) return false;
                for (int i = 0; i < a.Count; i++)
                {
                    var x = a[i];
                    var y = b[i];
                    if (x.Material != y.Material || x.Mode != y.Mode ||
                        !Same(x.Positions, y.Positions) || !Same(x.Normals, y.Normals) ||
                        !Same(x.Uvs, y.Uvs) || !Same(x.Indices, y.Indices)) return false;
                }
                return true;
            }

            public int GetHashCode(List<MeshPart> parts)
            {
                unchecked
                {
                    int hash = parts.Count;
                    foreach (var p in parts)
                    {
                        hash = (hash * 31 + p.Mode) * 31 + p.Material;
                        hash = (hash * 31 + p.Positions.Count) * 31 + p.Indices.Count;
                        foreach (var v in p.Positions) hash = hash * 31 + v.GetHashCode();
                        foreach (var i in p.Indices) hash = hash * 31 + i;
                    }
                    return hash;
                }
            }
        }
    }
}
