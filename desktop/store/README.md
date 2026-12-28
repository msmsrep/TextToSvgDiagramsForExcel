# Microsoft Store の掲載素材

Partner Center（Store ID `9N78SZM66WM9`）に登録する掲載情報と画像。設計は [docs/desktop-design.md](../../docs/desktop-design.md) §9.4。

| ファイル | Partner Center での入力先 |
|---|---|
| [listing.en.md](./listing.en.md) / [listing.ja.md](./listing.ja.md) | ストア掲載情報（英語 / 日本語）の説明・機能・キーワード・キャプションなど |
| [certification-notes.md](./certification-notes.md) | 申請オプション →「認定の注意事項」と、制限付き機能（`runFullTrust`）の理由 |
| `images/screenshots/en/*.png` / `images/screenshots/ja/*.png` | 各言語の「スクリーンショット（デスクトップ）」。1920 × 1080 |
| `images/promo/hero-16x9.en.png` / `hero-16x9.ja.png` | 各言語の「16:9 スーパー ヒーロー アート」。3840 × 2160。文字を入れない（ストアが製品名を重ねるため） |
| `images/promo/poster-9x16.en.png` / `poster-9x16.ja.png` | 各言語の「9:16 ポスター アート」。1440 × 2160 |
| `images/promo/box-1x1.en.png` / `box-1x1.ja.png` | 各言語の「1:1 ボックス アート」。2160 × 2160 |
| `images/promo/store-logo-300.png` | 「ストア ロゴ」（1:1）。300 × 300 |

- 画像は、実画面（`raw/`）に見出しと背景を合成したものです。画面や文言が変わったら、次の順に作り直してください（Excel は閉じておく。Python の Pillow と Inkscape が必要）。

  ```powershell
  dotnet build desktop/TextToSvgDiagramsForExcel.Desktop.sln
  ./desktop/store/capture-screenshots.ps1 -Language ja
  ./desktop/store/capture-screenshots.ps1 -Language en
  python desktop/store/make-store-art.py
  ```

- 実画面は、MSIX 外の Debug ビルドと Excel 16 で撮ります。Excel はリボン・タイトル バー・数式バーを除き、言語やアカウント名が写らないようにしています。「文章から」の図は、AI の答えをそのまま使っています。
- `icon.svg` は、大きく使ってもぼやけないように `assets/icon-300.png` をなぞったものです。
- プライバシー ポリシーの URL は紹介ページの `#privacy` で、デスクトップ版の項も含みます。
