using System;
using System.Collections.Generic;
using System.Linq;
using Autodesk.Revit.DB;

namespace RevitGltfExporter.Adapters
{
    internal sealed class RevitPropertyCollector : System.IDisposable
    {
        private readonly Units _metricUnits = new Units(UnitSystem.Metric);

        public int ConversionFailures { get; private set; }
        public string FirstFailure { get; private set; }

        public void Dispose() => _metricUnits.Dispose();

        public Dictionary<string, object> Collect(Element element)
        {
            var values = new Dictionary<string, object>();
            if (element == null) return values;
            // ParameterSet order varies even between two exports in the same session.
            // Several built-ins share a localized label. Prefer a non-null display
            // string, then the stable parameter id, for both ordinary and cached GLB.
            var ordered = element.Parameters.Cast<Parameter>()
                .Select(p => new { Item = p, Name = p?.Definition?.Name })
                .Where(x => !string.IsNullOrEmpty(x.Name))
                .OrderBy(x => x.Name, StringComparer.Ordinal)
                .ThenBy(x => x.Item.StorageType == StorageType.String ? 0 : 1)
                .ThenBy(x => RevitApiVersion.ElementIdToString(x.Item.Id), StringComparer.Ordinal);
            foreach (var entry in ordered)
            {
                var parameter = entry.Item;
                var name = entry.Name;
                if (string.IsNullOrEmpty(name) || values.ContainsKey(name)) continue;
                object value = null;
                switch (parameter.StorageType)
                {
                    case StorageType.String: value = parameter.AsString(); break;
                    case StorageType.Integer: value = parameter.AsInteger(); break;
                    case StorageType.Double:
                        if (!parameter.HasValue) break;
                        try
                        {
                            value = ConvertDouble(parameter);
                        }
                        catch (Autodesk.Revit.Exceptions.ApplicationException ex)
                        {
                            // Never substitute an internal value with an unknown unit.
                            ConversionFailures++;
                            if (FirstFailure == null)
                                FirstFailure = RevitApiVersion.ElementIdToString(element.Id) + " / " + name + ": " + ex.Message;
                        }
                        break;
                    case StorageType.ElementId:
                        value = RevitApiVersion.ElementIdToString(parameter.AsElementId());
                        break;
                }
                if (value != null) values[name] = value;
            }
            return values;
        }

        private double ConvertDouble(Parameter parameter)
        {
            var value = parameter.AsDouble();
            // Select units by physical quantity, independently of project display settings.
#if REVIT2021_OR_LATER
#if REVIT2021
            var spec = parameter.Definition.GetSpecTypeId();
#else
            var spec = parameter.Definition.GetDataType();
#endif
            if (spec == SpecTypeId.Number) return value;
            ForgeTypeId unit;
            if (UnitUtils.IsValidUnit(spec, UnitTypeId.Meters)) unit = UnitTypeId.Meters;
            else if (UnitUtils.IsValidUnit(spec, UnitTypeId.SquareMeters)) unit = UnitTypeId.SquareMeters;
            else if (UnitUtils.IsValidUnit(spec, UnitTypeId.CubicMeters)) unit = UnitTypeId.CubicMeters;
            else
            {
                using (var format = _metricUnits.GetFormatOptions(spec))
                    unit = format.GetUnitTypeId();
            }
#else
            var spec = parameter.Definition.UnitType;
            if (spec == UnitType.UT_Number) return value;
            DisplayUnitType unit;
            if (UnitUtils.IsValidDisplayUnit(spec, DisplayUnitType.DUT_METERS)) unit = DisplayUnitType.DUT_METERS;
            else if (UnitUtils.IsValidDisplayUnit(spec, DisplayUnitType.DUT_SQUARE_METERS)) unit = DisplayUnitType.DUT_SQUARE_METERS;
            else if (UnitUtils.IsValidDisplayUnit(spec, DisplayUnitType.DUT_CUBIC_METERS)) unit = DisplayUnitType.DUT_CUBIC_METERS;
            else
            {
                using (var format = _metricUnits.GetFormatOptions(spec))
                    unit = format.DisplayUnits;
            }
#endif
            return UnitUtils.ConvertFromInternalUnits(value, unit);
        }
    }
}
