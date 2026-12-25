using System.Collections.Generic;
using GltfExporter.Shared;

namespace RevitGltfExporter.Core
{
    // Consumes one completed element at a time. Host material indices may change
    // between links, so compare the actual material before matching geometry.
    public sealed class RevitBatchWriter
    {
        private readonly StreamingExport _export;
        private readonly ExportOptions _options;
        private readonly string _version;
        private readonly Dictionary<(string, float, float, float, float, float, float), int> _palette =
            new Dictionary<(string, float, float, float, float, float, float), int>();
        private MeshTemplateCache _templates = new MeshTemplateCache();
        private GltfBuilder _builder;
        private bool _viewDependent;

        public RevitBatchWriter(StreamingExport export, ExportOptions options, string version)
        {
            _export = export;
            _options = options;
            _version = version;
            _builder = RevitExportWriter.CreateBuilder(version);
        }

        public void Add(RevitElementData element, IList<RevitMaterialData> materials, bool viewDependent = false)
        {
            // Levels and grids can face the view even when the building rotates.
            // Publish them with their actual matrices outside the shared template.
            if (_viewDependent != viewDependent)
            {
                Flush();
                _viewDependent = viewDependent;
            }
            int Resolve(int index)
            {
                if (index < 0 || index >= materials.Count) return -1;
                var m = materials[index];
                var key = (m.Name, m.Red, m.Green, m.Blue, m.Alpha, m.Metallic, m.Roughness);
                if (!_palette.TryGetValue(key, out int slot))
                    _palette.Add(key, slot = _builder.AddMaterial(RevitExportWriter.ToMaterial(m)));
                return slot;
            }

            var parts = RevitExportWriter.Parts(element, Resolve);
            if (parts.Count == 0) return;
            var mesh = _templates.GetOrAdd(parts, () => _export.AddMesh(_builder, element.Name, parts,
                () => RevitExportWriter.Emit(_builder, element.Name, parts, _options)));
            RevitExportWriter.AddNode(_builder, mesh, element, _options);
            if (_export.EndRecord(_builder.Root.Nodes.Count, _templates.Bytes, element.InstancePath, element.ElementId))
                Flush();
        }

        public bool CancellationRequested => _export.CancellationRequested;

        public bool BeginLink(string definition, string path, double[] transform)
        {
            return !_options.EnableDraco && _export.BeginModule(definition, path, transform, Flush);
        }

        public void EndLink()
        {
            _export.EndModule(Flush);
        }

        public void Flush()
        {
            if (_builder.Root.Nodes.Count == 0) return;
            _export.WriteBatch(_builder, _viewDependent);
            _templates = new MeshTemplateCache();
            _palette.Clear();
            _builder = RevitExportWriter.CreateBuilder(_version);
        }
    }
}
