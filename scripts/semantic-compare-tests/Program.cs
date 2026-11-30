using System.Text.Json;
using BlazorSemanticCompare.Helpers;
using BlazorSemanticCompare.Services;

var service = new JsonProcessingService();
var checks = 0;

JsonElement? Parse(string? json)
{
    if (json is null) return null; // Missing property, not JSON null.
    using var document = JsonDocument.Parse(json);
    return document.RootElement.Clone();
}

void Check(bool condition, string message)
{
    checks++;
    if (!condition) throw new Exception(message);
}

JsonDiffNode Compare(string? before, string? after, bool enabled) =>
    service.Compare(Parse(before), Parse(after), "value", enabled);

string?[] emptyValues = [null, "null", "\"\"", "[]"];
foreach (var before in emptyValues)
foreach (var after in emptyValues)
{
    var normalized = Compare(before, after, true);
    Check(normalized.Kind == DiffKind.Unchanged, $"{before ?? "(missing)"} equals {after ?? "(missing)"} when enabled.");
    Check(normalized.Before?.GetRawText() == before && normalized.After?.GetRawText() == after,
        "Normalization must preserve the original values.");
    var expected = before == after ? DiffKind.Unchanged
        : before is null ? DiffKind.Added : after is null ? DiffKind.Removed : DiffKind.Modified;
    Check(Compare(before, after, false).Kind == expected, "Disabled toggle must retain strict comparison.");
}

foreach (var nonempty in new[] { "{}", "[null]", "[\"\"]", "[\"example.com\"]", "\" \"", "0", "false", "\"<<<COMPUTED>>>\"" })
foreach (var empty in emptyValues)
{
    Check(Compare(empty, nonempty, true).Kind != DiffKind.Unchanged, $"Do not normalize {nonempty}.");
    Check(Compare(nonempty, empty, true).Kind != DiffKind.Unchanged, $"Do not normalize {nonempty} in reverse.");
}

const string beforeRules = """
[{"name":"allow_apim","destination_fqdns":[],"destination_ip_groups":[],"source_ip_groups":[],"destination_ports":["443"]},
 {"name":"allow_real_change","destination_fqdns":["old.example.com"]}]
""";
const string afterRules = """
[{"name":"allow_real_change","destination_fqdns":["new.example.com"]},
 {"name":"allow_apim","destination_fqdns":null,"destination_ip_groups":null,"destination_ports":["443"]}]
""";
var rules = Compare(beforeRules, afterRules, true);
Check(rules.Kind == DiffKind.Modified, "Real changes must keep the collection modified.");
Check(rules.Children!.Single(n => n.PropertyName == "allow_apim").Kind == DiffKind.Unchanged,
    "Matched, reordered rules with only empty/null/missing noise must be unchanged.");
Check(rules.Children!.Single(n => n.PropertyName == "allow_real_change").Kind == DiffKind.Modified,
    "Real FQDN changes must stay modified.");
Check(Compare(beforeRules, afterRules, false).Children!.Single(n => n.PropertyName == "allow_apim").Kind == DiffKind.Modified,
    "Turning the toggle off must restore empty-value differences.");
Check(Compare("[]", "[{\"name\":\"new\",\"destination_fqdns\":[]}]", true).Kind != DiffKind.Unchanged,
    "Adding a rule containing an empty array must remain a change.");
Check(Compare("[{\"name\":\"old\",\"destination_fqdns\":[]}]", "[]", true).Kind != DiffKind.Unchanged,
    "Removing a rule containing an empty array must remain a change.");

var mergedAfter = JsonSerializer.SerializeToElement(JsonComputedMerger.MergeAfterWithComputed(
    Parse("{\"destination_fqdns\":null}"), Parse("{\"destination_fqdns\":true}")));
var computed = service.Compare(Parse("{\"destination_fqdns\":[]}"), mergedAfter, "rule", true);
Check(computed.Children!.Single().Kind == DiffKind.Modified, "Unknown-after-apply must never become an empty value.");

Console.WriteLine($"All {checks} semantic-compare checks passed.");
