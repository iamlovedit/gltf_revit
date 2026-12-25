using System;
using System.Collections.Generic;
using GltfExporter.Shared;

namespace RevitGltfExporter.Core
{
    public sealed class RevitExportWriter
    {
        public void Write(
            IList<RevitElementData> elements,
            IList<RevitMaterialData> materials,
            ExportOptions options,
            string sourceVersion,
            string outputPath)
        {
            if (elements == null) throw new ArgumentNullException(nameof(elements));
            if (materials == null) throw new ArgumentNullException(nameof(materials));
            if (options == null) throw new ArgumentNullException(nameof(options));
            if (string.IsNullOrWhiteSpace(outputPath)) throw new ArgumentException("Output path is required.", nameof(outputPath));

            var builder = CreateBuilder(sourceVersion);
            foreach (var m in materials) builder.AddMaterial(ToMaterial(m ?? new RevitMaterialData()));
            foreach (var element in elements)
            {
                if (element == null) continue;
                var parts = Parts(element, i => i >= 0 && i < materials.Count ? i : -1);
                if (parts.Count == 0) continue;
                int mesh = Emit(builder, element.Name, parts, options);
                AddNode(builder, mesh, element, options);
            }
            builder.WriteGlbAtomically(outputPath);
        }

        internal static GltfBuilder CreateBuilder(string sourceVersion)
        {
            var builder = new GltfBuilder();
            builder.Root.Extras = new Dictionary<string, object>
            {
                { "schemaVersion", "1.0.0" },
                { "source", "Revit" },
                { "unit", "meter" },
                { "sourceVersion", sourceVersion ?? string.Empty }
            };
            return builder;
        }

        internal static GltfMaterial ToMaterial(RevitMaterialData material)
        {
            var gltf = new GltfMaterial
            {
                Name = material.Name,
                AlphaMode = material.Alpha < 0.999f ? "BLEND" : null
            };
            gltf.PbrMetallicRoughness.BaseColorFactor = new[] { material.Red, material.Green, material.Blue, material.Alpha };
            gltf.PbrMetallicRoughness.MetallicFactor = Clamp01(material.Metallic);
            gltf.PbrMetallicRoughness.RoughnessFactor = Clamp01(material.Roughness);
            return gltf;
        }

        internal static List<MeshPart> Parts(RevitElementData element, Func<int, int> resolve)
        {
            var parts = new List<MeshPart>(element.Primitives.Count);
            foreach (var p in element.Primitives)
            {
                if (p == null || p.Indices.Count == 0 || p.Positions.Count == 0) continue;
                if (p.Normals.Count != p.Positions.Count || p.Indices.Count % 3 != 0 ||
                    p.Positions.Count % 3 != 0 || (p.Uvs.Count != 0 && p.Uvs.Count != p.Positions.Count / 3 * 2))
                    throw new InvalidOperationException("Incomplete vertex data for element " + element.ElementId);
                parts.Add(new MeshPart(GltfPrimitiveMode.Triangles, resolve(p.MaterialIndex),
                    p.Positions, p.Normals, p.Uvs, p.Indices));
            }
            return parts;
        }

        internal static int Emit(GltfBuilder builder, string name, List<MeshPart> parts, ExportOptions options)
        {
            var mesh = new GltfMesh { Name = name };
            foreach (var primitive in parts)
            {
                var minMax = ComputeMinMax(primitive.Positions);
                int? material = primitive.Material < 0 ? (int?)null : primitive.Material;
                GltfPrimitive gltfPrimitive;
                if (options.EnableDraco)
                {
                    gltfPrimitive = builder.AddDracoPrimitive(
                        primitive.Positions.ToArray(), minMax.min, minMax.max,
                        primitive.Normals.Count > 0 ? primitive.Normals.ToArray() : null,
                        primitive.Uvs.Count > 0 ? primitive.Uvs.ToArray() : null,
                        primitive.Indices.ToArray(), material, options.DracoCompressionLevel);
                }
                else
                {
                    var pos = builder.AddFloat3Accessor(primitive.Positions, minMax.min, minMax.max, GltfTarget.ArrayBuffer);
                    var normal = builder.AddFloat3Accessor(primitive.Normals, null, null, GltfTarget.ArrayBuffer);
                    var index = builder.AddIndexAccessor(primitive.Indices);
                    gltfPrimitive = new GltfPrimitive { Material = material, Indices = index };
                    gltfPrimitive.Attributes["POSITION"] = pos;
                    gltfPrimitive.Attributes["NORMAL"] = normal;
                    if (primitive.Uvs.Count > 0)
                    {
                        gltfPrimitive.Attributes["TEXCOORD_0"] = builder.AddFloat2Accessor(primitive.Uvs, GltfTarget.ArrayBuffer);
                    }
                }
                mesh.Primitives.Add(gltfPrimitive);
            }
            return builder.AddMesh(mesh);
        }

        internal static void AddNode(GltfBuilder builder, int meshIndex, RevitElementData element, ExportOptions options)
        {
            var extras = new Dictionary<string, object> { { "elementId", element.ElementId } };
            if (!string.IsNullOrEmpty(element.InstancePath)) extras["instancePath"] = element.InstancePath;
            if (!string.IsNullOrEmpty(element.Category)) extras["category"] = element.Category;
            if (!string.IsNullOrEmpty(element.Family)) extras["family"] = element.Family;
            if (!string.IsNullOrEmpty(element.Type)) extras["type"] = element.Type;
            if (options.IncludeProperties && element.Parameters != null) extras["parameters"] = element.Parameters;
            builder.AddNode(new GltfNode { Name = element.Name, Mesh = meshIndex, Matrix = element.Matrix, Extras = extras });
        }

        private static float Clamp01(float value)
        {
            return value < 0f ? 0f : (value > 1f ? 1f : value);
        }

        private static (float[] min, float[] max) ComputeMinMax(IList<float> positions)
        {
            var min = new[] { float.MaxValue, float.MaxValue, float.MaxValue };
            var max = new[] { float.MinValue, float.MinValue, float.MinValue };
            for (var i = 0; i + 2 < positions.Count; i += 3)
            {
                for (var k = 0; k < 3; k++)
                {
                    var value = positions[i + k];
                    if (value < min[k]) min[k] = value;
                    if (value > max[k]) max[k] = value;
                }
            }
            return (min, max);
        }
    }
}
