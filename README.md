<h1 align="center">ThreatVision Console</h1>

<p align="center">
  <strong>Node.js · Express · YOLO ONNX · Socket.IO · Vercel</strong><br />
  <em>Console tático de visão computacional para detecção de armas, facas e pessoas com máscara em tempo real.</em>
</p>

<p align="center">
  <a href="https://github.com/sidnei-almeida/weapon-threat-detection-console"><strong>Ver no GitHub</strong></a>
</p>

<p align="center">
  <img src="https://img.shields.io/badge/Node.js-20+-339933?logo=node.js&logoColor=white" alt="Node.js" />
  <img src="https://img.shields.io/badge/Express-5-000000?logo=express&logoColor=white" alt="Express" />
  <img src="https://img.shields.io/badge/YOLO-ONNX-DC2626" alt="YOLO ONNX" />
  <img src="https://img.shields.io/badge/Socket.IO-4-010101?logo=socket.io&logoColor=white" alt="Socket.IO" />
  <img src="https://img.shields.io/badge/Deploy-Vercel-000000?logo=vercel&logoColor=white" alt="Vercel" />
  <img src="https://img.shields.io/badge/License-MIT-green.svg" alt="MIT License" />
</p>

---

## O que é

Um **dashboard executivo dark theme** para monitoramento de ameaças com inferência YOLO local. O console transforma detecções do modelo em um fluxo de trabalho de analista: selecionar câmera, acompanhar feed ao vivo com estética CCTV, inspecionar bounding boxes, revisar eventos de alto risco e fazer upload de imagens para análise.

A UI consome a API Express (`/api/*`). Em desenvolvimento local, alertas em tempo real chegam via **Socket.IO**; na Vercel, o feed usa **HTTP** (`POST /api/analyze`).

> **Modelo padrão:** `models/roadvision_yolo_fp32.onnx` — classes `gun`, `knife`, `person_with_mask` (ver `dataset/data.yaml`).

---

## Painéis e fluxo

| Área | Função |
|------|--------|
| **Live Monitor** | Feed de vídeo com overlay CCTV, seleção de câmera, inferência contínua e bounding boxes |
| **Upload Review** | Upload de imagem estática para análise pontual |
| **Incident Queue** | Fila de eventos de alto risco |
| **Analytics** | Tendências de confiança e estatísticas |

```mermaid
flowchart LR
  USER[Analista]
  UI[ThreatVision UI]
  API[Express API]
  YOLO[YOLO ONNX]
  VIDEOS[Vídeos demo]

  USER --> UI
  UI -->|frames JPEG| API --> YOLO
  VIDEOS --> UI
  YOLO --> API --> UI
```

---

## Principais recursos

### Monitor ao vivo

- **6 câmeras demo** — vídeos em `public/videos/` servidos como `CAM 01` … `CAM 06`
- **Overlay CCTV** — vignette, scanlines, ruído SVG, glitch e badge REC (puramente visual; não altera o pipeline de inferência)
- **Bounding boxes** — escala correta com `object-fit: contain`, resilientes a resize e zoom
- **Badge de inferência** — taxa aproximada de análise em tempo real

### Evidências ao lado do vídeo

- **Close-up** — recorte ampliado que acompanha o objeto detectado
- **Why this score** — quantos pontos cada fator soma na nota de risco
- **Sightings** — em que momentos do clipe cada classe apareceu; clicar na faixa volta àquele ponto
- **Zone Activity** — mapa de calor do quadro da câmera, por tempo de permanência do objeto

Tudo sai da linha do tempo de detecções e do modelo de ameaça (`public/js/sceneInsights.js`).

### Detecção e ameaças

- **YOLO local ONNX** — FP32 recomendado; INT8 disponível para experimentos
- **Classes** — `gun`, `knife`, `person_with_mask`
- **Threat scoring** — pesos por classe, bônus de quantidade e contexto (`src/yolo/assessThreat.js`)
- **Níveis de risco** — `critical` · `high` · `medium` · `low` · `none`
- **Backend alternativo** — Roboflow via variáveis de ambiente (útil na Vercel se o cold start do ONNX estourar timeout)

### Boot e identidade visual

- **Loading screen** — boot elegante com warmup do modelo (`/api/warmup`), sincronização de câmeras e barra de progresso
- **Favicon** — escudo + retícula alinhados à marca ThreatVision

### Indicadores de sistema

- Status **Live / Offline** por câmera
- Contadores de incidentes e câmeras online
- Timeline de detecções e painel **THREAT EVENT**

---

## Design system

Pensado para sessões longas de monitoramento: base escura, acento vermelho tático, tipografia mono para dados.

| Elemento | Implementação |
|----------|---------------|
| **Tipografia** | IBM Plex Mono (marca/dados) + Inter (UI) + JetBrains Mono |
| **Paleta** | `#080808` base · `#DC2626` alerta · `#22C55E` live |
| **Feed CCTV** | Filtro `saturate(0.7)` só no display; frames enviados ao YOLO permanecem em cor original |
| **Bounding boxes** | Cores por classe/confiança; cantoneiras táticas nos retângulos |
| **Cards** | Painéis com bordas sutis e hierarquia por zona |

Tokens em `public/css/dashboard.css`.

---

## Severidade e classes

Risco é regra de negócio sobre a saída do modelo, definida em `public/js/yolo/threatModel.js` (usada pelo dashboard, worker, servidor e scripts). A classe define a escala; a confiança só move o score dentro da faixa da classe — uma arma nunca cai para `low`.

| Classe | Score (conf. mínima → conf. alta) |
|--------|-----------------------------------|
| `gun` | 45 → 80 |
| `knife` | 40 → 68 |
| `person_with_mask` | 15 → 35 |

Contexto que eleva o score (score de cena, 0–100):

| Fator | Efeito |
|-------|--------|
| Persistência | Arma vista em frames consecutivos acumula evidência e aumenta a certeza efetiva; picos de 1 frame decaem em ~3 s |
| Arma + pessoa mascarada | até +15 |
| Múltiplas armas | +10 |
| Arma em cena > 3 s | até +10, proporcional à confiança do modelo |

| Nível | Score |
|-------|-------|
| **critical** | ≥ 85 |
| **high** | 65–84 |
| **medium** | 40–64 |
| **low** | 1–39 |
| **none** | sem detecções |

---

## Stack

| Camada | Escolha |
|--------|---------|
| Runtime | Node.js 20+ |
| Servidor | Express 5 + Socket.IO (local) |
| Inferência | `onnxruntime-node` + modelos ONNX |
| Imagem | Sharp (pré-processamento) |
| Frontend | HTML/CSS/JS vanilla |
| Deploy | Vercel serverless (`api/index.js`) + CDN estática (`public/`) |

---

## Variáveis de ambiente

Copie `.env.example` para `.env`:

```env
PORT=3001
YOLO_MODEL=fp32
INFERENCE_FPS=12

# 0 = inferência no navegador (worker), igual à produção na Vercel
# USE_LOCAL_YOLO=0

# 1 = COOP/COEP, habilita WASM multi-thread no onnxruntime-web (~4x)
# CROSS_ORIGIN_ISOLATION=1

# Opcional — Roboflow na Vercel se ONNX falhar por timeout
# DETECTION_BACKEND=roboflow
# ROBOFLOW_API_KEY=
# ROBOFLOW_PROJECT_WEAPON=
# ROBOFLOW_PROJECT_MASK=
```

---

## Pipeline de inferência

O gargalo de um console de visão computacional não é o modelo em si, e sim
*onde* ele roda. Quando a inferência acontece na thread principal, cada frame
congela a interface inteira — animações, cliques e o próprio vídeo.

Aqui a inferência do navegador roda dentro de um **worker dedicado**
(`public/inference.worker.js`), e a análise anda **à frente** da reprodução: um
segundo `<video>`, escondido, salta para quadros que ainda não foram exibidos.
Quando um quadro chega à tela, as caixas dele já estão prontas.

```
ClipScout (vídeo escondido, adiantado)  →  [worker: preprocess + ONNX + NMS]
                                                        ↓
                          DetectionTimeline (caixas por tempo do quadro)
                                                        ↓
vídeo visível  →  requestVideoFrameCallback (tempo exato)  →  desenha as caixas
```

**Medido em Chromium headless, WASM single-thread, com o modelo a ~1 fps:**

| | Thread principal (antes) | Worker (agora) |
|---|---|---|
| FPS da interface | 2 | **60** |
| Intervalo entre frames (p50) | 800 ms | **16,7 ms** |
| Long tasks (>50 ms) em 15 s | 19 | **0** |
| Pior bloqueio | 842 ms | **0 ms** |

**Caixa na tela × caixa do modelo para aquele mesmo quadro** (WASM com 4 threads,
~3 análises por segundo; IoU médio e atraso efetivo):

| Câmera | Antes | 1ª exibição | Ao rever o clipe |
|---|---|---|---|
| CAM 01 | 34% · 592 ms | 84% · ~0 ms | 88% · ~0 ms |
| CAM 02 | 59% · 550 ms | 88% · ~0 ms | 90% · ~0 ms |
| CAM 03 | 15% · 550 ms | 53% · ~0 ms | 64% · ~0 ms |
| CAM 04 | 57% · 550 ms | 91% · ~0 ms | 95% · ~0 ms |
| CAM 05 | 57% · 592 ms | 89% · ~0 ms | 95% · ~0 ms |

Na CAM 03 o limite é o próprio modelo, que perde a arma entre quadros vizinhos.

A velocidade do modelo não mudou — o que mudou é que ela deixou de travar a
interface. Detalhes do pipeline:

- **Análise adiantada** (`public/js/clipScout.js`): modelo lento custa detalhe,
  nunca atraso. Primeiro cobre o clipe com quadros espaçados, no ritmo que o
  aparelho aguenta, e depois preenche os intervalos até `INFERENCE_FPS`. Cada
  quadro é analisado uma única vez; com o clipe completo, o modelo descansa.
- **Uma exibição por vez**: o clipe toca uma vez e para no último quadro, com as
  caixas dele. O play recomeça do início.
- **Linha do tempo** (`public/js/detectionTimeline.js`): resultados são guardados
  pelo tempo do quadro de origem e pareados por classe + IoU. Entre dois
  resultados a caixa é interpolada, e a suavização usa quadros dos dois lados,
  então não atrasa a caixa.
- **Máquina sobrecarregada**: se a análise ficar para trás, o vídeo espera um
  instante em vez de seguir sem caixas.
- **Eventos em sincronia**: risco, painel e fila de incidentes acompanham o quadro
  exibido, não a análise que corre à frente.
- **Câmera ao vivo de verdade**: não há futuro para analisar. O mesmo desenho vale
  exibindo a imagem com um pequeno atraso fixo.
- **Buffers reaproveitados** no worker (canvas, `Float32Array`, tensor), sem
  alocar 1,2 M floats por frame.
- **`onnxruntime-web` sob demanda**: ~1,5 MB que só entram na página no
  fallback para navegadores sem Worker/OffscreenCanvas.

---

## Quick start

```bash
git clone https://github.com/sidnei-almeida/weapon-threat-detection-console.git
cd weapon-threat-detection-console

npm install
cp .env.example .env

npm run dev
```

Abra [http://localhost:3001](http://localhost:3001).

> **Nota:** A loading screen aguarda o warmup do modelo YOLO. Na primeira requisição após cold start (Vercel), a inferência pode demorar mais.

### Scripts de validação

```bash
npm run inspect:onnx          # metadados + inferência dummy
npm run test:image -- ./images/gun_01_valid.jpg
npm run test:video -- public/videos/demo-test-dataset.mp4
npm run test:threat
npm test                      # integração
npm run test:unit             # linha do tempo e leitor adiantado
```

Imagens de exemplo em `images/` · classes em `dataset/data.yaml`.

---

## Deploy na Vercel

1. Importe o repositório em [vercel.com](https://vercel.com).
2. Framework preset: **Other**
3. Deploy (sem variáveis obrigatórias).

### Como funciona na Vercel

| Componente | Onde roda |
|------------|-----------|
| UI + vídeos + modelo ONNX | CDN estática (`public/`) |
| API leve (`/api/cameras`, eventos…) | Serverless (~sem onnxruntime-node) |
| **Inferência YOLO** | **Navegador** (`onnxruntime-web` + `/models/roadvision_yolo_fp32.onnx`) |

Isso evita o limite de **250 MB** da função serverless (o pacote `onnxruntime-node` tem ~580 MB).

Localmente (`npm run dev`) a inferência continua no **servidor** via `onnxruntime-node`.

### Assets no repositório

```
public/videos/*.mp4
public/models/roadvision_yolo_fp32.onnx
models/roadvision_yolo_fp32.onnx   (cópia para dev local)
```

---

## Estrutura do repositório

```
weapon-threat-detection-console/
├── api/
│   └── index.js                 # Entry serverless Vercel
├── public/
│   ├── css/dashboard.css        # Design system
│   ├── js/                      # videoFeed, dashboard, boot, cctvOverlay
│   │   ├── clipScout.js         # Analisa o clipe à frente da reprodução
│   │   ├── detectionTimeline.js # Caixas por tempo do quadro
│   │   ├── sceneInsights.js     # Close-up, nota de risco, aparições e mapa de calor
│   │   ├── yoloClient.js        # Proxy para o worker (+ fallback main thread)
│   │   └── yolo/postprocess.js  # NMS e formatação (compartilhado com o worker)
│   ├── inference.worker.js      # ONNX fora da thread principal
│   ├── videos/                  # Câmeras demo (CAM 01–05)
│   └── favicon.svg
├── server/
│   ├── app.js                   # Express app (local + Vercel)
│   ├── index.js                 # Dev server + Socket.IO
│   └── services/                # localYolo, roboflow, threatEngine, videoCameras
├── src/yolo/                    # preprocess, postprocess, assessThreat, loadModel
├── models/                      # ONNX FP32 / INT8
├── dataset/data.yaml            # Classes do modelo
├── scripts/                     # Testes CLI
├── vercel.json
├── readme_model.md              # Referência de estilo para este README
└── .env.example
```

---

## API usada pela UI

| Área | Endpoints |
|------|-----------|
| Sistema | `GET /api/health`, `GET /api/warmup` |
| Inferência | `POST /api/analyze`, `POST /api/analyze/url` |
| Câmeras | `GET /api/cameras` |
| Eventos | `GET /api/events`, `GET /api/events/:id`, `PATCH .../review`, `PATCH .../false-alarm` |
| Stats | `GET /api/stats`, `GET /api/confidence-trend` |

---

## Aviso

Detecções do modelo e scores de ameaça são para **demonstração e monitoramento analítico apenas**. Não constituem aconselhamento de segurança operacional nem substituem protocolos oficiais de resposta a incidentes. Sempre valide alertas com fontes primárias e equipes humanas.

---

## Licença e autor

**MIT License**

**Sidnei Alves de Almeida** — [@sidnei-almeida](https://github.com/sidnei-almeida)
