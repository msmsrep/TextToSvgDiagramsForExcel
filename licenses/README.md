# licenses

配布物に入れる、サードパーティのライセンス文のうち、パッケージ自体に付いていないもの。

| フォルダ | 内容 | 使う場所 |
|---|---|---|
| `model/` | 文章から図を作るモデル（Qwen3.5-0.8B を加工したもの）の `LICENSE` と、変更点を書いた `NOTICE` | `scripts/model-parts.js`（サイト）、デスクトップ版の csproj。GitHub Release にもモデルと一緒に置く |
| `npm/<パッケージ名>/` | npm パッケージにライセンス文がないもの | `scripts/third-party-notices.js` |
| `nuget/<パッケージ名>/` | NuGet パッケージにライセンス文がないもの | デスクトップ版の csproj |

- `npm/onnxruntime-web/` は NuGet の `Microsoft.ML.OnnxRuntime` 1.31.0 に付いているもの。onnxruntime-web を更新したら、これも対応する版に替える。
- `npm/js-yaml/` は `mermaid` のファイルの中にバンドルされているため、個別に置く。
- `nuget/AvalonEdit/` は、パッケージの nuspec にある著作権表示と MIT License の定型文から作った。
- ライセンス文のないパッケージが増えると、`npm run build` と `pack.ps1` がエラーで止まる。
