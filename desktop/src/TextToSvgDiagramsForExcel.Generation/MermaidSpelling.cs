using System.Text.Json;
using System.Text.RegularExpressions;

namespace TextToSvgDiagramsForExcel.Generation;

/// <summary>
/// Corrects misspelled words in the labels of a tuned model's diagram ("Reqest", "GuitarHub")
/// from the text it was made from. The add-in has the same in src/core/spelling.ts.
/// </summary>
public static partial class MermaidSpelling
{
    /// <summary>How far apart two words may be, as a share of the longer one's letters.</summary>
    private const double MaxDistance = 0.3;

    /// <summary>For names written like GitHub, which no ordinary word is mistaken for.</summary>
    private const double MaxNameDistance = 0.34;

    /// <summary>English words the model learned to write (MermaidTraining/make_words.py).</summary>
    private static readonly Lazy<HashSet<string>> s_known = new(() =>
    {
        using var stream = typeof(MermaidSpelling).Assembly.GetManifestResourceStream("words.en.json")!;
        return JsonSerializer.Deserialize<HashSet<string>>(stream)!;
    });

    /// <summary>Small words are near too many others to be what a misspelled word means ("thes" is not "then").</summary>
    private static readonly HashSet<string> s_smallWords =
    [
        "also", "been", "does", "each", "else", "from", "have", "into", "more", "once", "only",
        "over", "some", "than", "that", "them", "then", "there", "these", "they", "this", "those",
        "were", "what", "when", "where", "which", "will", "with", "your",
    ];

    private static readonly HashSet<string> s_endings =
    [
        "", "s", "es", "ed", "d", "e", "ing", "er", "or", "r", "al", "ion", "ation", "ment",
        "y", "ies", "ied", "ly", "ance", "able", "ting", "ted", "ping", "ped",
    ];

    /// <summary>
    /// The code with each word of its labels that the text does not have, but that is nearly
    /// one of the text's words, replaced with that word.
    /// </summary>
    public static string Fix(string text, string code)
    {
        var source = SourceWord().Matches(text).Select(m => m.Value).Distinct()
            .Where(w => !s_smallWords.Contains(w.ToLowerInvariant())).ToArray();
        if (source.Length == 0)
        {
            return code;
        }
        var lowerText = text.ToLowerInvariant();
        return MapLabels(code, label => LabelWord().Replace(
            MixedWord().Replace(label, m => lowerText.Contains(m.Value.ToLowerInvariant(), StringComparison.Ordinal)
                ? m.Value
                : FillKatakana(m.Groups[1].Value, m.Groups[2].Value, source) ?? m.Value),
            m => Correct(m.Value, source, lowerText)));
    }

    /// <summary>
    /// The text's katakana word that starts and ends so, when there is just one: the model
    /// sometimes slips into letters inside a word ("プrintサーバー" for プリントサーバー).
    /// </summary>
    private static string? FillKatakana(string start, string end, string[] source)
    {
        var found = source.Where(w => w.Length > start.Length + end.Length
            && w.StartsWith(start, StringComparison.Ordinal) && w.EndsWith(end, StringComparison.Ordinal)).ToArray();
        return found.Length == 1 ? found[0] : null;
    }

    private static string Correct(string word, string[] source, string lowerText)
    {
        var w = word.ToLowerInvariant();
        if (lowerText.Contains(w, StringComparison.Ordinal) || s_known.Value.Contains(w))
        {
            return word;
        }
        string? best = null;
        var bestDistance = double.PositiveInfinity;
        foreach (var candidate in source)
        {
            var c = candidate.ToLowerInvariant();
            // The first letter is rarely wrong, and this keeps a word of another script out.
            if (c[0] != w[0] || SameStem(w, c))
            {
                continue;
            }
            var distance = (double)EditDistance(w, c) / Math.Max(w.Length, c.Length);
            if (distance <= (IsName(candidate) ? MaxNameDistance : MaxDistance) && distance < bestDistance)
            {
                best = candidate;
                bestDistance = distance;
            }
        }
        if (best is null || IsName(best))
        {
            return best ?? word;
        }
        var first = word[0] == w[0] ? char.ToLowerInvariant(best[0]) : char.ToUpperInvariant(best[0]);
        return first + best[1..];
    }

    /// <summary>A capital after the first letter: GitHub, HTTPS.</summary>
    private static bool IsName(string word) => word.Skip(1).Any(char.IsAsciiLetterUpper);

    /// <summary>Two forms of one word (approve, approval): neither is a misspelling of the other.</summary>
    private static bool SameStem(string a, string b)
    {
        var shared = a.AsSpan().CommonPrefixLength(b);
        return shared >= 3 && s_endings.Contains(a[shared..]) && s_endings.Contains(b[shared..]);
    }

    private static int EditDistance(string a, string b)
    {
        var previous = Enumerable.Range(0, b.Length + 1).ToArray();
        for (var i = 1; i <= a.Length; i++)
        {
            var row = new int[b.Length + 1];
            row[0] = i;
            for (var j = 1; j <= b.Length; j++)
            {
                row[j] = Math.Min(Math.Min(previous[j] + 1, row[j - 1] + 1), previous[j - 1] + (a[i - 1] == b[j - 1] ? 0 : 1));
            }
            previous = row;
        }
        return previous[b.Length];
    }

    /// <summary>Applies f to what a reader sees of the code, not to ids and keywords.</summary>
    private static string MapLabels(string code, Func<string, string> f)
    {
        var lines = code.Split('\n');
        Func<string, string> map = MermaidPrompt.KindOf(code) switch
        {
            "sequence" => line => SequenceLabel().Replace(line, m => m.Groups[1].Value + f(m.Groups[2].Value)),
            "gantt" => line => GanttSetting().IsMatch(line) ? line : GanttLabel().Replace(line, m => m.Groups[1].Success
                ? m.Groups[1].Value + f(m.Groups[2].Value)
                : f(m.Groups[3].Value) + m.Groups[4].Value),
            _ => line => Quoted().Replace(line, m => f(m.Value)),
        };
        return string.Join("\n", lines.Take(1).Concat(lines.Skip(1).Select(map)));
    }

    [GeneratedRegex("[A-Za-z]{4,}|[ァ-ヴー]{4,}")]
    private static partial Regex SourceWord();

    [GeneratedRegex(@"([ァ-ヴー]+)[A-Za-z\u0400-\u04FF]+(?: [a-z]+)*([ァ-ヴー]*)")]
    private static partial Regex MixedWord();

    [GeneratedRegex("[A-Za-z]{4,}|[ァ-ヴー]{3,}")]
    private static partial Regex LabelWord();

    [GeneratedRegex(@"^(\s*(?:participant|actor)\s+\S+\s+as\s+|\s*(?:alt|else|opt|loop|par|and|critical|break)\s+|[^:]*:)(.*)$")]
    private static partial Regex SequenceLabel();

    [GeneratedRegex(@"^\s*(?:dateFormat|axisFormat|excludes|includes|tickInterval|todayMarker|weekday)\b")]
    private static partial Regex GanttSetting();

    [GeneratedRegex(@"^(\s*(?:title|section)\s+)(.*)$|^([^:]*)(:.*)$")]
    private static partial Regex GanttLabel();

    [GeneratedRegex("\"[^\"]*\"")]
    private static partial Regex Quoted();
}
