# Conversor de Mídia

Ferramenta no navegador para converter vídeos e arquivos de mídia em MP3 em lote e criar vídeos MP4 com capa a partir de áudio. A conversão usa FFmpeg WebAssembly no próprio navegador: os arquivos selecionados não são enviados para um servidor.

## Links

- **Site publicado:** https://marcos-scox.github.io/conversor-midia/
- **Repositório GitHub:** https://github.com/marcos-scox/conversor-midia

## Como usar

Abra o site e aguarde o carregamento inicial do motor FFmpeg (aproximadamente 31 MB, baixado do CDN na primeira visita). Na aba **Vídeo → MP3**, adicione um ou mais arquivos, escolha a qualidade e baixe os resultados quando a fila terminar. Na aba **MP3 → Vídeo com capa**, selecione um áudio, opcionalmente escolha uma imagem e ajuste formato, enquadramento, FPS e qualidade antes de gerar o MP4.

Os arquivos são processados localmente no navegador. O motor FFmpeg precisa de conexão à internet para o primeiro carregamento; depois de carregado, a conversão acontece no dispositivo do usuário.

## Estrutura

```text
.
├── index.html
├── assets/
│   └── favicon.svg
├── src/
│   ├── css/
│   │   └── styles.css
│   └── js/
│       └── conversor.js
└── manus-routes.json
```

O JavaScript de conversão foi separado do HTML sem alterações; a atualização visual está em `src/css/styles.css`.

## Executar localmente

Sirva a pasta raiz com qualquer servidor HTTP estático. Por exemplo:

```bash
python3 -m http.server 3000
```

Depois, abra `http://localhost:3000` no navegador.
