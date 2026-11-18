using System.Text.RegularExpressions;

namespace TextToSvgDiagramsForExcel.Generation;

/// <summary>
/// Fixed repairs of a model's code before it is checked: slips that have one right reading
/// and that mermaid either rejects or reads into a wrong diagram.
/// </summary>
public static partial class MermaidTidy
{
    public static string Apply(string code)
    {
        if (string.IsNullOrWhiteSpace(code))
        {
            return code;
        }
        var lines = code.Replace("\r\n", "\n").Split('\n')
            .Select(l => l.TrimEnd())
            .Where(l => l.Length > 0)
            .ToList();
        if (MermaidPrompt.KindOf(code) == "sequence")
        {
            // `participant P asプリントサーバー`: mermaid reads the whole as a name, without the label.
            lines = lines.Select(l => GluedAs().Replace(l, "$1 as $2")).ToList();
            // The app's diagrams show what passes between participants, not what one does alone
            // (MermaidTraining/README.md), and a message to oneself draws a loop that reads as noise.
            lines = lines.Where(l => SelfMessage().Match(l) is not { Success: true } m || m.Groups[1].Value != m.Groups[2].Value).ToList();
        }
        return string.Join("\n", lines);
    }

    // Only before a non-ASCII letter, so English names such as "assistant" are left alone.
    [GeneratedRegex(@"^(\s*(?:participant|actor)\s+\S+)\s+as(?=[^\x00-\x7F])(.+)$")]
    private static partial Regex GluedAs();

    [GeneratedRegex(@"^\s*([^\s:>-]+)\s*(?:-->>|->>|--x|-x|--\)|-\)|-->|->)\s*([^\s:]+)\s*:")]
    private static partial Regex SelfMessage();
}
