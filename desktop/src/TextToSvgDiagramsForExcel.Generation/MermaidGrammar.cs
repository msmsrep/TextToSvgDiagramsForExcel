namespace TextToSvgDiagramsForExcel.Generation;

/// <summary>
/// The answer a tuned model may give, as a Lark grammar for ONNX Runtime GenAI's guidance:
/// one ```mermaid block in the app's way of writing (MermaidPrompt.System, the training data).
/// Tokens outside it cannot be chosen, so slips such as a node without an ID, a gantt chart
/// without dateFormat or `as` run into the name do not happen. What the grammar cannot see
/// (a message to oneself, the meaning) is left to MermaidTidy and the model.
/// </summary>
public static class MermaidGrammar
{
    // A gantt line is one lexeme. As rules, a task name would also match "section …" and the
    // lexer, which takes the longest match, would read a section as an unfinished task (and a
    // name's last space would leave none for " :"), so the model could not end the line.
    private const string GanttSetting = "section [^\\n;#]+|axisFormat [^\\n]+|excludes [^\\n]+";

    // Task names are at most 40 characters (27 in the training data), so a model that has
    // lost the line's form cannot run on to the token limit.
    private const string GanttTask =
        "[^:\\n]{0,39}[^: \\n] :((crit|milestone|done|active), )*([a-z][a-z0-9_]*, )?"
        + "(" + GanttDate + "|after [a-z][a-z0-9_]*( [a-z][a-z0-9_]*)*), ([0-9]+[dwhm]|" + GanttDate + ")";

    // A day, or a day and a time in a chart of hours (dateFormat YYYY-MM-DD HH:mm).
    private const string GanttDate = "[0-9]{4}-[0-9]{2}-[0-9]{2}( [0-9]{2}:[0-9]{2})?";

    // A task named like a setting ("dateFormat …") is not a task: without this, a model that
    // starts a second dateFormat line keeps writing it until the token limit.
    private const string GanttKeyword = "(title|dateFormat|axisFormat|excludes|includes|section|todayMarker|tickInterval|weekday)[^\\n]*";

    /// <summary>The grammar for a kind (auto, flowchart, sequence or gantt): auto allows any of the three.</summary>
    public static string For(string kind)
    {
        var diagram = kind switch
        {
            "flowchart" => "flowchart",
            "sequence" => "sequence",
            "gantt" => "gantt",
            _ => "flowchart | sequence | gantt",
        };
        return $$"""
            start: "```mermaid\n" diagram "\n```"
            diagram: {{diagram}}

            flowchart: "flowchart " ("TD" | "LR") ("\n    " fline)+
            fline: fnode (fedge fnode)*
            fnode: ID fshape?
            fshape: "[\"" LABEL "\"]" | "{\"" LABEL "\"}" | "([\"" LABEL "\"])" | "((\"" LABEL "\"))" | "[(\"" LABEL "\")]"
            fedge: " --> " | " -->|\"" LABEL "\"| " | " -.-> " | " ==> "

            sequence: "sequenceDiagram" ("\n" INDENT sline)+
            sline: participant | message | block | "end" | "else" (" " TEXT)? | note
            participant: ("participant " | "actor ") ID " as " TEXT
            message: ID ARROW ID ": " TEXT
            block: ("alt" | "opt" | "loop" | "par" | "and" | "critical" | "break") " " TEXT
            note: "Note " ("over " ID ("," ID)? | "right of " ID | "left of " ID) ": " TEXT

            gantt: "gantt" ("\n    title " TEXT)? "\n    dateFormat YYYY-MM-DD" " HH:mm"? ("\n    " (GSETTING | GTASK))+

            ID: /[A-Za-z][A-Za-z0-9_]*/
            LABEL: /[^"\n]+/
            TEXT: /[^\n;#]+/
            INDENT: /( {4})+/
            ARROW: "->>" | "-->>" | "-x" | "--x" | "-)" | "--)"
            GSETTING: /{{GanttSetting}}/
            GTASK: /{{GanttTask}}/ & ~/{{GanttKeyword}}/
            """;
    }
}
