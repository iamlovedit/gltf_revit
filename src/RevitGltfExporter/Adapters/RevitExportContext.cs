using System.Collections.Generic;
using Autodesk.Revit.DB;
using RevitGltfExporter.Core;

namespace RevitGltfExporter.Adapters
{
    internal sealed class RevitExportContext : IExportContext
    {
        private Document _document;
        private sealed class LinkState
        {
            public Document Document;
            public string Path;
            public RevitElementData Parent;
            public int Material;
            public List<RevitMaterialData> Materials;
            public Dictionary<string, int> MaterialIndices;
            public Transform Basis;
            public Transform LinkFrame;
            public XYZ Anchor;
            public bool Module;
        }

        private readonly Stack<LinkState> _links = new Stack<LinkState>();
        private readonly RevitBatchWriter _stream;
        private Transform _basis;
        private Transform _linkFrame;
        private XYZ _anchor;
        private string _instancePath = "";
        private int _anonymousLinks;
        private readonly RevitPropertyCollector _properties;
        private readonly List<RevitElementData> _elements = new List<RevitElementData>();
        private List<RevitMaterialData> _materials = new List<RevitMaterialData>();
        private Dictionary<string, int> _materialIndices = new Dictionary<string, int>();
        private readonly Stack<Transform> _transforms = new Stack<Transform>();
        private RevitElementData _current;
        private int _currentMaterial = -1;

        public RevitExportContext(Document document, RevitPropertyCollector properties)
            : this(document, properties, null) { }

        public RevitExportContext(Document document, RevitPropertyCollector properties, RevitBatchWriter stream)
        {
            _stream = stream;
            _document = document;
            _properties = properties;
            _transforms.Push(Transform.Identity);
        }

        public IList<RevitElementData> Elements => _elements;
        public IList<RevitMaterialData> Materials => _materials;
        public bool Start() => true;
        public void Finish() { }
        public bool IsCanceled() => _stream?.CancellationRequested == true;
        public RenderNodeAction OnViewBegin(ViewNode node) => RenderNodeAction.Proceed;
        public void OnViewEnd(ElementId elementId) { }

        public RenderNodeAction OnElementBegin(ElementId elementId)
        {
            _basis = null;
            _current = new RevitElementData
            {
                ElementId = RevitApiVersion.ElementIdToString(elementId),
                InstancePath = _instancePath
            };
            return RenderNodeAction.Proceed;
        }

        public void OnElementEnd(ElementId elementId)
        {
            // Link callbacks restore both the parent and its document. Do all host
            // reads here, and only for elements that the writer will actually emit.
            if (_current != null && _current.Primitives.Exists(p => p.Indices.Count > 0 && p.Positions.Count > 0))
            {
                if (_current.ElementId != RevitApiVersion.ElementIdToString(elementId))
                    throw new System.InvalidOperationException("Mismatched element callback for " + _current.ElementId);
                var element = _document.GetElement(elementId);
                _current.Name = SafeName(element);
                _current.Category = element?.Category?.Name;
                _current.Parameters = _properties?.Collect(element);
                if (element is FamilyInstance instance)
                {
                    var symbol = instance.Symbol;
                    _current.Family = symbol?.FamilyName;
                    _current.Type = symbol?.Name;
                }
                else _current.Type = element?.Name;
                if (_stream == null) _elements.Add(_current);
                else _stream.Add(_current, _materials, _linkFrame != null && element is DatumPlane);
            }
            _basis = null;
            _current = null;
        }

        public RenderNodeAction OnInstanceBegin(InstanceNode node)
        {
            _transforms.Push(_transforms.Peek().Multiply(node.GetTransform()));
            return RenderNodeAction.Proceed;
        }
        public void OnInstanceEnd(InstanceNode node) { if (_transforms.Count > 1) _transforms.Pop(); }
        public RenderNodeAction OnLinkBegin(LinkNode node)
        {
            _links.Push(new LinkState
            {
                Document = _document, Path = _instancePath, Parent = _current, Material = _currentMaterial,
                Basis = _basis, LinkFrame = _linkFrame, Anchor = _anchor, Materials = _materials, MaterialIndices = _materialIndices
            });
            // Drop the link's material table at link end. Meshes refer to the batch palette.
            if (_stream != null)
            {
                _materials = new List<RevitMaterialData>();
                _materialIndices = new Dictionary<string, int>();
            }
            _basis = null;
            _instancePath += "/" + (_current?.ElementId ?? "link-" + (++_anonymousLinks));
            _document = node.GetDocument();
            _current = null;
            _currentMaterial = -1;
            var frame = _transforms.Peek().Multiply(node.GetTransform());
            if (_stream == null) _transforms.Push(frame);
            else
            {
                // Compute relative polymeshes inside the link. Cancelling a large
                // world transform numerically would introduce false vertex differences.
                _linkFrame = _linkFrame == null ? frame : _linkFrame.Multiply(frame);
                _transforms.Push(Transform.Identity);
                if (_links.Peek().Parent != null)
                    _links.Peek().Module = _stream.BeginLink(_document.ProjectInformation?.UniqueId,
                        _instancePath, InstanceMatrix(_linkFrame, XYZ.Zero));
            }
            return RenderNodeAction.Proceed;
        }
        public void OnLinkEnd(LinkNode node)
        {
            if (_links.Count == 0) return;
            var state = _links.Pop();
            if (state.Module) _stream.EndLink();
            _document = state.Document;
            _instancePath = state.Path;
            _current = state.Parent;
            _currentMaterial = state.Material;
            _materials = state.Materials;
            _materialIndices = state.MaterialIndices;
            _basis = state.Basis;
            _linkFrame = state.LinkFrame;
            _anchor = state.Anchor;
            _transforms.Pop();
        }
        public RenderNodeAction OnFaceBegin(FaceNode node) => RenderNodeAction.Proceed;
        public void OnFaceEnd(FaceNode node) { }
        public void OnRPC(RPCNode node) { }
        public void OnLight(LightNode node) { }

        public void OnMaterial(MaterialNode node)
        {
            var id = node.MaterialId;
            var key = id == null || id == ElementId.InvalidElementId ? "fallback" : "rvt:" + RevitApiVersion.ElementIdToString(id);
            if (_instancePath.Length > 0) key = _instancePath + "/" + key;
            int index;
            if (_materialIndices.TryGetValue(key, out index))
            {
                _currentMaterial = index;
                return;
            }

            var material = id == null || id == ElementId.InvalidElementId ? null : _document.GetElement(id) as Material;
            var color = material?.Color ?? node.Color;
            var data = new RevitMaterialData
            {
                Key = key,
                Name = material?.Name ?? "material",
                Red = Byte01(color?.Red ?? 200),
                Green = Byte01(color?.Green ?? 200),
                Blue = Byte01(color?.Blue ?? 200),
                Alpha = 1f - (material?.Transparency ?? (int)(node.Transparency * 100)) / 100f,
                Metallic = material == null ? 0f : material.Shininess / 128f,
                Roughness = material == null ? 0.8f : 1f - material.Smoothness / 100f
            };
            _currentMaterial = _materials.Count;
            _materials.Add(data);
            _materialIndices[key] = _currentMaterial;
        }

        public void OnPolymesh(PolymeshTopology polymesh)
        {
            if (_current == null || _currentMaterial < 0) return;
            var primitive = _current.Primitives.Find(p => p.MaterialIndex == _currentMaterial);
            if (primitive == null)
            {
                primitive = new RevitPrimitiveData { MaterialIndex = _currentMaterial };
                _current.Primitives.Add(primitive);
            }
            var baseIndex = primitive.Positions.Count / 3;
            var points = polymesh.GetPoints();
            var normals = polymesh.GetNormals();
            var uvs = polymesh.GetUVs();
            var hasUvs = uvs != null && uvs.Count == points.Count;
            var transform = _transforms.Peek();
            if (points.Count == 0) return;
            // Each element has a single glTF matrix. Express all nested instances in
            // the first polymesh's frame, before reducing double precision to float.
            bool local = false;
            double ox = 0, oy = 0, oz = 0;
            if (_stream != null)
            {
                if (_basis == null)
                {
                    _basis = transform;
                    _anchor = points[0];
                    _current.Matrix = InstanceMatrix(_linkFrame?.Multiply(_basis) ?? _basis, _anchor);
                }
                local = ReferenceEquals(_basis, transform);
                if (!local) transform = _basis.Inverse.Multiply(transform);
                ox = _anchor.X;
                oy = _anchor.Y;
                oz = _anchor.Z;
            }
            if (hasUvs && primitive.Uvs.Count == 0 && baseIndex > 0)
                primitive.Uvs.AddRange(new float[baseIndex * 2]);
            // Most family meshes are already local. Avoid an identity transform and
            // native XYZ allocations for every vertex in this common case.
            XYZ Normal(XYZ n) => (local ? n : transform.OfVector(n)).Normalize();
            var perVertex = normals != null && normals.Count == points.Count;
            XYZ common = null;
            if (!perVertex)
            {
                if (normals != null && normals.Count > 0) common = Normal(normals[0]);
                else common = _stream == null ? XYZ.BasisZ :
                    (_linkFrame?.Multiply(_basis) ?? _basis).Inverse.OfVector(XYZ.BasisZ).Normalize();
            }
            for (var i = 0; i < points.Count; i++)
            {
                var point = local ? points[i] : transform.OfPoint(points[i]);
                const double feetToMeters = 0.3048;
                primitive.Positions.Add((float)((point.X - ox) * feetToMeters));
                primitive.Positions.Add((float)((point.Z - oz) * feetToMeters));
                primitive.Positions.Add((float)((oy - point.Y) * feetToMeters));
                var normal = common ?? Normal(normals[i]);
                primitive.Normals.Add((float)normal.X);
                primitive.Normals.Add((float)normal.Z);
                primitive.Normals.Add((float)(-normal.Y));
                if (hasUvs)
                {
                    primitive.Uvs.Add((float)uvs[i].U);
                    primitive.Uvs.Add((float)uvs[i].V);
                }
                else if (primitive.Uvs.Count > 0)
                {
                    primitive.Uvs.Add(0);
                    primitive.Uvs.Add(0);
                }
            }
            foreach (var facet in polymesh.GetFacets())
            {
                primitive.Indices.Add(baseIndex + facet.V1);
                primitive.Indices.Add(baseIndex + facet.V2);
                primitive.Indices.Add(baseIndex + facet.V3);
            }
        }

        private static double[] InstanceMatrix(Transform t, XYZ anchor)
        {
            // S * T * inverse(S), where S maps (x,y,z) to (x,z,-y) in metres.
            var x = t.BasisX;
            var y = t.BasisY;
            var z = t.BasisZ;
            var p = t.OfPoint(anchor);
            return new[]
            {
                x.X, x.Z, -x.Y, 0,
                z.X, z.Z, -z.Y, 0,
                -y.X, -y.Z, y.Y, 0,
                p.X * 0.3048, p.Z * 0.3048, -p.Y * 0.3048, 1
            };
        }

        private static string SafeName(Element element)
        {
            if (element == null) return "Unknown";
            return (element.Category?.Name ?? "Element") + "_" + (element.Name ?? "Element");
        }
        private static float Byte01(byte value) => value / 255f;
    }
}
