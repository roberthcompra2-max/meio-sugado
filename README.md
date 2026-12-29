# Meio Sugado — Meu Treino

Site instalável para treinar o meio sugado do TAF da PMMA, com contagem e correção pela câmera.
Sem login e sem servidor: a IA e o histórico ficam no aparelho.

## Publicar
São arquivos prontos, sem etapa de build. Coloque a pasta inteira em qualquer hospedagem com **HTTPS** (exigência da câmera), como GitHub Pages, Netlify ou Cloudflare Pages.
Ao publicar uma mudança, aumente `VERSION` em `sw.js`.

## Arquivos
- `detector.js`: regras do movimento (posições, limites de ângulo, motivos de erro)
- `app.js`: telas, câmera, cronômetro, voz, gravação
- `pose.js`: carrega o MediaPipe; `store.js`: histórico local; `sw.js`: uso offline
- `tests/`: `npm test`

## Terceiros
MediaPipe Tasks Vision 0.10.14 e modelo Pose Landmarker Lite (Google, Apache 2.0); fonte Barlow Condensed (OFL, `fonts/OFL.txt`).
