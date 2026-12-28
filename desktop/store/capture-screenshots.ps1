<#
.SYNOPSIS
  ストア画像に使う実画面を撮り、desktop/store/raw/<言語>/ に保存する。合成は make-store-art.py が行う。

.DESCRIPTION
  Debug ビルド（MSIX 外）と Excel を操作して撮る。Excel は閉じておくこと（空のブックを開き、保存せずに閉じる）。
  撮るのはアプリと、このスクリプトが開いた Excel のウィンドウだけ。Excel は、アカウント名の出る
  タイトルバーと、表示言語で変わる数式バーを切り落とす。アプリの設定ファイルは撮影後に元へ戻す。

.EXAMPLE
  dotnet build desktop/TextToSvgDiagramsForExcel.Desktop.sln
  ./desktop/store/capture-screenshots.ps1 -Language ja
  ./desktop/store/capture-screenshots.ps1 -Language en
#>
[CmdletBinding()]
param(
    [ValidateSet('ja', 'en')][string]$Language = 'ja'
)

$ErrorActionPreference = 'Stop'
$Exe = Join-Path $PSScriptRoot '..\src\TextToSvgDiagramsForExcel.Desktop\bin\Debug\net10.0-windows10.0.19041.0\win-x64\TextToSvgDiagramsForExcel.exe'
$Out = Join-Path $PSScriptRoot "raw\$Language"
# リボンを隠した Excel の、列見出しより上の高さ（表示倍率 125% での px）
$SheetTop = 98
$SettingsFile = Join-Path $env:LOCALAPPDATA 'TextToSvgDiagramsForExcel\settings.json'

$T = @{
    ja = @{
        New = '新規作成'; FromCells = 'セルから作成'; Gantt = 'ガントチャート'; FromText = '文章から作成'; Insert = 'Excel に挿入'; Refresh = 'シートの図を読み込み直す'
        Format = '形式'; Diagram = '編集する図'
        Flow = "flowchart TD`n    A([経費精算の申請]) --> B{10 万円を超える?}`n    B -->|いいえ| C[課長の承認]`n    B -->|はい| D[部長の承認]`n    C --> E([支払い])`n    D --> E"
        Text = '注文を受けたら在庫を確認する。在庫があれば発送し、なければ仕入先に発注する。'
        Rows = @(@('タスク', '開始', '日数', 'フェーズ'), @('要件定義', '2027/1/12', 5, '計画'), @('設計', '2027/1/19', 7, '計画'), @('開発', '2027/1/28', 14, '構築'), @('テスト', '2027/2/15', 7, '構築'), @('リリース', '2027/2/24', 3, '公開'))
        Shapes = "flowchart TD`n    A[受注] --> B{在庫あり?}`n    B -->|はい| C([出荷])`n    B -->|いいえ| D[仕入先に発注]"
        Error = "sequenceDiagram`n    participant 利用者`n    participant アプリ`n    participant Excel`n    利用者->>アプリ: Mermaid のコードを入力`n    アプリ-->>利用者: プレビューを表示`n    利用者->>アプリ 図を挿入`n    アプリ->>Excel: 画像を追加"
    }
    en = @{
        New = 'New'; FromCells = 'From cells'; Gantt = 'Gantt'; FromText = 'From text'; Insert = 'Insert to Excel'; Refresh = 'Reload the diagrams on the sheet'
        Format = 'Format'; Diagram = 'Diagram'
        Flow = "flowchart TD`n    A([Expense report]) --> B{Over `$1,000?}`n    B -->|No| C[Manager approval]`n    B -->|Yes| D[Director approval]`n    C --> E([Reimbursed])`n    D --> E"
        Text = 'When an order arrives, check the stock. If the item is in stock, ship it. If not, order it from the supplier.'
        Rows = @(@('Task', 'Start', 'Days', 'Phase'), @('Requirements', '2027/1/12', 5, 'Plan'), @('Design', '2027/1/19', 7, 'Plan'), @('Development', '2027/1/28', 14, 'Build'), @('Testing', '2027/2/15', 7, 'Build'), @('Release', '2027/2/24', 3, 'Launch'))
        Shapes = "flowchart TD`n    A[Order received] --> B{In stock?}`n    B -->|Yes| C([Ship it])`n    B -->|No| D[Order from supplier]"
        Error = "sequenceDiagram`n    participant User`n    participant App`n    participant Excel`n    User->>App: Type Mermaid code`n    App-->>User: Show the preview`n    User->>App Insert the diagram`n    App->>Excel: Add the picture"
    }
}[$Language]

# ---- UI Automation とウィンドウの撮影 ----

Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes, System.Drawing
Add-Type @'
using System; using System.Runtime.InteropServices;
public struct StoreRect { public int L, T, R, B; }
public static class StoreWin {
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out StoreRect r);
  [DllImport("dwmapi.dll")] public static extern int DwmGetWindowAttribute(IntPtr h, int a, out StoreRect r, int size);
  [DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr h, IntPtr dc, uint flags);
  [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr h, IntPtr after, int x, int y, int w, int hgt, uint flags);
}
'@
[void][StoreWin]::SetProcessDPIAware()
$AE = [Windows.Automation.AutomationElement]
$Scope = [Windows.Automation.TreeScope]

function Find-All($Root, [string]$Type) {
    $Root.FindAll($Scope::Descendants, [Windows.Automation.PropertyCondition]::new($AE::ControlTypeProperty, [Windows.Automation.ControlType]::$Type))
}
function Get-Pattern($Element, [string]$Name) {
    $type = [Type]"Windows.Automation.${Name}Pattern"
    $Element.GetCurrentPattern($type::Pattern)
}
function Get-AppWindows {
    $AE::RootElement.FindAll($Scope::Children, [Windows.Automation.PropertyCondition]::new($AE::ProcessIdProperty, $app.Id))
}
function Get-Main { $AE::FromHandle($app.MainWindowHandle) }
function Find-Id([string]$Id) {
    foreach ($w in Get-AppWindows) {
        $e = $w.FindFirst($Scope::Descendants, [Windows.Automation.PropertyCondition]::new($AE::AutomationIdProperty, $Id))
        if ($e) { return $e }
    }
}
function Find-Menu([string]$Prefix) {
    foreach ($w in Get-AppWindows) {
        $e = Find-All $w MenuItem | Where-Object { $_.Current.Name -like "$Prefix*" } | Select-Object -First 1
        if ($e) { return $e }
    }
    throw "Menu item not found: $Prefix"
}
function Open-Menu([string]$Prefix) {
    (Get-Pattern (Find-Menu $Prefix) ExpandCollapse).Expand()
    Start-Sleep -Milliseconds 700
}
function Set-Code([string]$Code) {
    $editor = (Get-Main).FindFirst($Scope::Descendants, [Windows.Automation.PropertyCondition]::new($AE::NameProperty, 'Mermaid code'))
    (Get-Pattern $editor Value).SetValue($Code)
    Start-Sleep 3
}
function Select-Item([string]$Combo, [int]$Index) {
    $box = Find-All (Get-Main) ComboBox | Where-Object { $_.Current.Name -eq $Combo }
    $expand = Get-Pattern $box ExpandCollapse
    $expand.Expand(); Start-Sleep -Milliseconds 400
    (Get-Pattern @(Find-All $box ListItem)[$Index] SelectionItem).Select()
    $expand.Collapse(); Start-Sleep -Milliseconds 700
}
function Invoke-Insert {
    $button = Find-All (Get-Main) Button | Where-Object { $_.Current.Name -eq $T.Insert }
    for ($i = 0; $i -lt 30 -and -not $button.Current.IsEnabled; $i++) { Start-Sleep -Milliseconds 300 }
    (Get-Pattern $button Invoke).Invoke()
    Start-Sleep 4
}
function Set-WindowSize([IntPtr]$Handle, [int]$Width, [int]$Height) {
    # 画面からはみ出すと下端が描かれないので、左上に寄せる（SWP_NOZORDER | SWP_NOACTIVATE）
    [void][StoreWin]::SetWindowPos($Handle, [IntPtr]::Zero, 20, 10, $Width, $Height, 0x14)
    Start-Sleep 2
}
function Save-Window([IntPtr]$Handle, [string]$Name, [int]$CutTop = 0) {
    $w = New-Object StoreRect; $f = New-Object StoreRect
    [void][StoreWin]::GetWindowRect($Handle, [ref]$w)
    [void][StoreWin]::DwmGetWindowAttribute($Handle, 9, [ref]$f, 16)   # 見えない枠を除いた範囲
    $full = [Drawing.Bitmap]::new($w.R - $w.L, $w.B - $w.T)
    $g = [Drawing.Graphics]::FromImage($full); $dc = $g.GetHdc()
    [void][StoreWin]::PrintWindow($Handle, $dc, 2)
    $g.ReleaseHdc($dc); $g.Dispose()
    $box = [Drawing.Rectangle]::new($f.L - $w.L, $f.T - $w.T + $CutTop, $f.R - $f.L, $f.B - $f.T - $CutTop)
    $cut = $full.Clone($box, $full.PixelFormat)
    $cut.Save((Join-Path $Out "$Name.png"), [Drawing.Imaging.ImageFormat]::Png)
    $cut.Dispose(); $full.Dispose()
    Write-Host "  $Name.png $($box.Width)x$($box.Height)"
}

# ---- 撮影 ----

if (Get-Process EXCEL -ErrorAction SilentlyContinue) { throw 'Excel を閉じてから実行してください。' }
New-Item -ItemType Directory -Force $Out | Out-Null
$settingsBackup = if (Test-Path $SettingsFile) { [IO.File]::ReadAllBytes($SettingsFile) }
$app = $null; $excel = $null; $ribbonHidden = $false
try {
    New-Item -ItemType Directory -Force (Split-Path $SettingsFile) | Out-Null
    @{ Language = $Language; Format = 'png'; Size = '1' } | ConvertTo-Json | Set-Content $SettingsFile

    $excel = New-Object -ComObject Excel.Application
    $excel.Visible = $true
    $book = $excel.Workbooks.Add()
    $sheet = $book.Worksheets.Item(1)
    $excel.WindowState = -4143   # xlNormal
    [void]$excel.ExecuteExcel4Macro('SHOW.TOOLBAR("Ribbon",False)'); $ribbonHidden = $true
    $statusBar = $excel.DisplayStatusBar; $excel.DisplayStatusBar = $false
    $excelHandle = [IntPtr]$excel.Hwnd

    $app = Start-Process $Exe -PassThru
    for ($i = 0; $i -lt 60 -and $app.MainWindowHandle -eq 0; $i++) { Start-Sleep -Milliseconds 500; $app.Refresh() }
    Start-Sleep 5

    # 1. エディターとプレビュー
    Set-WindowSize $app.MainWindowHandle 1130 880
    Set-Code $T.Flow
    Save-Window $app.MainWindowHandle 'editor'

    # 2. 文章から（AI の答えはそのまま使う）
    Open-Menu $T.New
    (Get-Pattern (Find-Menu $T.FromText) Invoke).Invoke(); Start-Sleep 1
    $textBox = Find-Id 'Input'
    (Get-Pattern $textBox Value).SetValue($T.Text); Start-Sleep -Milliseconds 500
    $dialog = [Windows.Automation.TreeWalker]::ControlViewWalker.GetParent($textBox)
    $dialogHandle = [IntPtr]$dialog.Current.NativeWindowHandle
    Set-WindowSize $dialogHandle 816 360
    Save-Window $dialogHandle 'fromtext-dialog'
    (Get-Pattern (Find-Id 'CreateButton') Invoke).Invoke()
    for ($i = 0; $i -lt 60 -and (Find-Id 'Input'); $i++) { Start-Sleep -Milliseconds 500 }
    Start-Sleep 3
    Save-Window $app.MainWindowHandle 'fromtext-result'

    # 3. セルの表からガントチャート
    for ($r = 0; $r -lt $T.Rows.Count; $r++) {
        # 文字列で入れると、Excel が数値と日付に直す
        for ($c = 0; $c -lt 4; $c++) { $sheet.Cells.Item($r + 1, $c + 1).Formula = [string]$T.Rows[$r][$c] }
    }
    $sheet.Range('B2:B6').NumberFormat = 'yyyy-mm-dd'
    $sheet.Range('A1:D1').Font.Bold = $true
    $sheet.Range('A1:D1').Interior.Color = 0xF7EBDD
    [void]$sheet.Range('A:D').EntireColumn.AutoFit()
    [void]$sheet.Range('A1:D6').Select()
    Set-WindowSize $excelHandle 900 800
    Set-WindowSize $app.MainWindowHandle 640 880
    $refresh = Find-All (Get-Main) Button | Where-Object { $_.Current.Name -eq $T.Refresh } | Select-Object -First 1
    (Get-Pattern $refresh Invoke).Invoke(); Start-Sleep 2
    Open-Menu $T.New; Open-Menu $T.FromCells
    $item = Find-Menu $T.Gantt
    (Get-Pattern $item Invoke).Invoke(); Start-Sleep 4
    [void]$sheet.Range('A8').Select()
    Invoke-Insert
    $picture = $sheet.Shapes.Item(1); $picture.LockAspectRatio = -1; $picture.Width = 340
    [void]$sheet.Range('A8').Select(); Start-Sleep 1
    Save-Window $app.MainWindowHandle 'gantt-app'
    Save-Window $excelHandle 'gantt-excel' $SheetTop

    # 4. 編集できる図形
    $picture.Delete(); [void]$sheet.Cells.Clear(); $sheet.Columns.ColumnWidth = $sheet.StandardWidth
    [void]$sheet.Range('B2').Select(); Start-Sleep 1
    (Get-Pattern $refresh Invoke).Invoke(); Start-Sleep 2
    Select-Item $T.Format 4
    Set-Code $T.Shapes
    Invoke-Insert
    $group = $sheet.Shapes.Item(1)
    [void]$group.Select(); Start-Sleep 1
    Save-Window $app.MainWindowHandle 'shapes-app'
    Save-Window $excelHandle 'shapes-excel' $SheetTop

    # 5. エラーのある行
    Set-WindowSize $app.MainWindowHandle 1130 880
    Select-Item $T.Diagram 0
    Select-Item $T.Format 0
    Set-Code $T.Error
    Save-Window $app.MainWindowHandle 'error'
} finally {
    if ($app) {
        $app.Refresh()
        if (-not $app.HasExited) { [void]$app.CloseMainWindow(); if (-not $app.WaitForExit(6000)) { Stop-Process -Id $app.Id } }
    }
    if ($excel) {
        if ($ribbonHidden) { [void]$excel.ExecuteExcel4Macro('SHOW.TOOLBAR("Ribbon",True)'); $excel.DisplayStatusBar = $statusBar }
        $book.Close($false); $excel.Quit()
        $sheet = $book = $picture = $group = $excel = $null
        [GC]::Collect(); [GC]::WaitForPendingFinalizers()
        # 続けて実行できるよう、Excel が終わるのを待つ
        Get-Process EXCEL -ErrorAction SilentlyContinue | Wait-Process -Timeout 30 -ErrorAction SilentlyContinue
    }
    if ($settingsBackup) { [IO.File]::WriteAllBytes($SettingsFile, $settingsBackup) } else { Remove-Item $SettingsFile -ErrorAction SilentlyContinue }
}
