namespace GltfExporter.Shared
{
    public class ExportOptions
    {
        public bool EnableDraco { get; set; } = false;
        public int DracoCompressionLevel { get; set; } = 7;
        public bool IncludeProperties { get; set; } = true;
        public bool LargeModel { get; set; }
        public bool Incremental { get; set; }
    }
}
