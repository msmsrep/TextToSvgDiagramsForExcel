using System.IO;
using System.Text.Json;
using TextToSvgDiagramsForExcel.Generation;

namespace TextToSvgDiagramsForExcel.Desktop.Tests;

/// <summary>
/// The cases of test/fixtures/textModel.json, which test/textModel.test.ts runs against
/// the add-in's port (src/core/textModel.ts): both read the model's answers the same way.
/// </summary>
public class TextModelFixtureTests
{
    private static readonly JsonElement s_fixture =
        JsonDocument.Parse(File.ReadAllText(Path.Combine(AppContext.BaseDirectory, "fixtures", "textModel.json"))).RootElement;

    private static IEnumerable<JsonElement[]> Cases(string name) =>
        s_fixture.GetProperty(name).EnumerateArray().Select(c => c.EnumerateArray().ToArray());

    private static string? Text(JsonElement e) => e.ValueKind == JsonValueKind.Null ? null : e.GetString();

    [Fact]
    public void ExtractsTheCode()
    {
        foreach (var c in Cases("extractCode"))
        {
            Assert.Equal(c[1].GetString(), MermaidPrompt.ExtractCode(c[0].GetString()!));
        }
    }

    [Fact]
    public void TellsWhenTheBlockIsClosed()
    {
        foreach (var c in Cases("isComplete"))
        {
            Assert.Equal(c[1].GetBoolean(), MermaidPrompt.IsComplete(c[0].GetString()!));
        }
    }

    [Fact]
    public void TellsTheKind()
    {
        foreach (var c in Cases("kindOf"))
        {
            Assert.Equal(Text(c[1]), MermaidPrompt.KindOf(c[0].GetString()!));
        }
    }

    [Fact]
    public void MatchesTheRequestedKind()
    {
        foreach (var c in Cases("matchesKind"))
        {
            Assert.Equal(c[2].GetBoolean(), MermaidPrompt.MatchesKind(c[0].GetString()!, c[1].GetString()));
        }
    }

    [Fact]
    public void Tidies()
    {
        foreach (var c in Cases("tidy"))
        {
            Assert.Equal(c[1].GetString(), MermaidTidy.Apply(c[0].GetString()!));
        }
    }

    [Fact]
    public void CorrectsSpelling()
    {
        foreach (var c in Cases("spelling"))
        {
            Assert.Equal(c[2].GetString(), MermaidSpelling.Fix(c[0].GetString()!, c[1].GetString()!));
        }
    }

    [Fact]
    public void AsksATunedModelAsInTraining()
    {
        foreach (var c in Cases("tunedRequest"))
        {
            Assert.Equal(c[2].GetString(), Assert.Single(MermaidPrompt.TunedMessages(c[0].GetString()!, c[1].GetString()!)).Text);
        }
        foreach (var c in Cases("chatPrompt"))
        {
            Assert.Equal(c[1].GetString(), ChatFormat.For("qwen3_5_text").Render([new ChatMessage(ChatRole.User, c[0].GetString()!)]));
        }
    }
}
