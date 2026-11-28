# Implementation Plan: Transporte de luz unificado com tipos de luz parametrizáveis

**Branch**: `feature/042-transporte-de-luz-unificado` | **Date**: 2026-11-25 | **Spec**: [spec.md](./spec.md)

**Input**: Feature specification from `specs/042-transporte-de-luz-unificado/spec.md` · Pesquisa:
[research.md](./research.md) · Base: a 011 (luzes, fechamento, luz de área no desenho), a 013 (sombras por luz, sombra
de área por raios), a 033/039 (estrutura de raios, a onda), a 034 (refração, cáusticas, névoa), a 037 (canal temporal,
filtro) e a 041 (céu e nuvens)

## Summary

1. **A fonte declarada uma vez (C3)**: o campo `source` no pool `Light` (medidas, forma, marcas) e o módulo
   `light_source` — a incidência, o ponto da fonte para uma amostra, o ângulo sólido, a interseção com um raio. As
   classes de borda mantêm o vocabulário; entra `AreaLight` com a forma (R1, R2).
2. **O estado das fontes (C3)**: o Resource `LightState` — a contagem, a lista das fontes visíveis e o quadro da última
   mudança de cada uma, calculados na GPU com o retrato numa série 037. Substitui os dois detectores e as contagens por
   sistema (R10).
3. **A luz de área pela área (C3)**: o desenho recorta o lobo pela forma; os acertos de raio, a névoa e a luz no meio
   amostram um ponto da fonte com o raio de sombra até ele; a sombra de área amostra pela forma (R3).
   3a. **A sombra no mesmo sistema (C3 + C4)**: as vistas da fonte — uma estrutura só de páginas (tabela, série 037,
   alocação, orçamento, pedidos) com o tipo de vista declarando o dado e quem o produz (opaco, meio em coluna, meio em
   intervalos). Qualquer ponto pede a página no nível que precisa; a reserva grossa cobre a cena; a fonte extensa pela
   fração visível por raio; as nuvens e a água como tipos de vista, com o ganho da 041 preservado (R17).

4. **A fonte vista por raio e a regra da luz direta (C3)**: a interseção com as fontes no kernel de luz da onda, para
   acertos e escapes; o disco do sol em `scene_environment`; os pesos da amostragem múltipla entre "amostrar a fonte" e
   "o ramo que a atinge". Saem `refraction_lights_seen` e `refraction_glint` (R4, R5).
5. **Dividir ou sortear (C3)**: os lobos delta seguidos enquanto há vaga, qualquer vaga divide, sem vaga o lobo menor
   é truncado; o sorteio só nos lobos contínuos (R6).
6. **O caminho guardado e a luz recalculada (C3)**: os registros por pixel com todos os pontos em que a luz entra, numa
   série 037 por páginas; o passe que os repõe na onda e recalcula a luz quando o `LightState` acusa mudança (R7, R15).
7. **A escolha entre muitas fontes (C3)**: `light_choose`, com os tetos no perfil (R8).
8. **A superfície emissora como fonte (C3)**: a lista de emissores montada na GPU por evento, a amostragem deles na
   luz direta, pesada com o acerto pelo ramo (R9).
9. **Os meios (C3)**: `medium_phase` e `medium_light` no lugar das quatro fases e dos três laços; as outras fontes nas
   nuvens (R11).
10. **As cáusticas (C3)**: a emissão dos fótons pela forma de cada fonte, com a potência na unidade certa (R12).
11. **Céu, ambiente e exposição (C3 + C4)**: o disco do sol numa declaração só, lido na GPU; o `EnvironmentMap` como
    luz ambiente pré-filtrada; a exposição automática por medição com adaptação em série 037 (R13, R14).
12. **Perfis (C3)**: os orçamentos do transporte e os parâmetros da GI em `RENDER_PROFILES` (R16).
13. **Cenas e verificação**: as cenas do app sem os contornos; a referência f64 de cada forma; os casos com as fontes
    mudando a cada quadro contra o estado parado (FR-016, FR-017).

## Technical Context

**Language/Version**: TypeScript 5.9 (strict, `exactOptionalPropertyTypes`, `noUncheckedIndexedAccess`), ESM; WGSL

**Primary Dependencies**: WebGPU; nenhuma dependência nova de runtime

**Storage**: N/A (fixtures em `src/__smokes__/fixtures/`)

**Testing**: Vitest 4 — o empacotamento de `source` por tipo de luz, o módulo `light_source` contra a referência f64
(ângulo sólido, interseção, ponto da amostra), os pesos da amostragem múltipla (somam 1), a regra de vagas (o espelho
da tomada de vaga), o `LightState` (o que dispara mudança), a composição dos kernels (laços com teto, ligações por
estágio antes e depois), os perfis; smokes de navegador: `lighting` (casos por forma: `disc-light`, `sphere-light`,
`source-seen`), `refraction` (`gems-still`, `gems-turning`, `source-through-glass`, `lights-turning` contra o parado),
`globalIllumination` (`area-by-area`, `emitter-direct`, `lights-turning`), `fog` (`area-beam`), `caustics`
(`spot`, `area`, `point-radius`), `clouds` (`local-light`), `sky` (`sun-once`), `hdr` (`auto-exposure`); os existentes
sem regressão

**Target Platform**: Chrome/Edge com WebGPU; piso Apple M4 (`apple-metal-3`); nada específico de fabricante

**Project Type**: biblioteca (engine) + cenas no app `claflow-web`

**Performance Goals** (M4, 1280 × 720): a vitrine das gemas não mais lenta que hoje (~55 ms por quadro, ~34 ms na
refração, medidos em 2026-11-25); cada fonte visível a raios a mais ≤ 0,3 ms; o passe que recalcula a luz dos caminhos
guardados ≤ 30 % do custo da refração da cena e só nos quadros em que as fontes mudam; as cenas sem luz de área, sem
emissor e com as fontes paradas ≤ 3 % acima de antes

**Constraints**: Resource + evento + Flow, sem helpers, sem `core.create` em Flow; nada na CPU por quadro; estado entre
quadros só pelo canal 037; laços de GPU com teto constante; produção não importa `reference/`; os limites de ligação
são os do adaptador, verificados pela composição real; nenhum teto de valor para esconder ruído; sombra e
visibilidade contra a geometria; páginas e arena onde couber, sem estrutura paralela; a física da água e a simulação
das nuvens não mudam

**Scale/Scope**: C3 (luzes, pontos de cena, `light_source`, `LightState`, sombra de área, estrutura de raios e onda,
refração, GI, névoa, cáusticas, céu, nuvens só na iluminação, perfis); C4 (exposição, estágios padrão); referência;
smokes; cenas no claflow-web; docs

## Constitution Check

| Princípio                       | Avaliação                                                                                                                                                                                              |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **I. Camadas e importação**     | Tudo novo na C3 pelos contratos da C2; a exposição automática na C4, onde a apresentação já está                                                                                                       |
| **II. Domínio na borda**        | A autoria fala em tipo de luz, raio, tamanho, forma, visível, sombra; `source`, marcas, listas e registros são internos                                                                                |
| **III. Resource como contrato** | `LightState`, os registros dos caminhos, a lista de emissores e a medição da exposição são descritores de Resources; nenhum buffer criado em Flow                                                      |
| **IV. ECS e Flows**             | Flows novos com fase e dependência declaradas (`LightStateFlow`, o recálculo dentro do `RefractionFlow`, a medição da exposição); a lista de emissores por evento de geometria e de material           |
| **V. Testes**                   | Referência f64 por forma; todo recurso com histórico com caso de fontes mudando a cada quadro; unidade para todo empacotamento e regra na CPU; os existentes sem regressão                             |
| **VI. Documentação**            | Guia de luzes e de transporte; JSDoc nos exports; ROADMAP (`042`) e PENDENCIAS                                                                                                                         |
| **VII. Série temporal**         | **Corrige violações existentes**: `refraction_stamps`, `refraction_blocks`, `refraction_ends` (PRs #58/#59) e o `hash` das cáusticas guardam estado entre quadros fora do canal; passam a séries (R15) |
| **Restrições técnicas**         | Sem dependências; API aditiva (`AreaLight`, `visible`, `ToneMapping.auto`, perfis); `refraction_glint`/`refraction_lights_seen` e as contagens por sistema saem (internos)                             |
| **Quality gates**               | `npm run ci` + os smokes novos e os existentes                                                                                                                                                         |

Sem violação nova. Três observações em Complexity Tracking.

## Project Structure

### Documentation (this feature)

```text
specs/042-transporte-de-luz-unificado/
├── plan.md
├── research.md
├── data-model.md
├── quickstart.md
├── contracts/
│   └── light-transport.md
└── tasks.md             # /speckit-tasks
```

### Source Code (repository root)

```text
src/elements/scene/
├── Light.ts                          # o campo `source`
├── DirectionalLight.ts · PointLight.ts · SpotLight.ts · RectLight.ts
├── AreaLight.ts                      # novo: a de área com a forma
├── LightState.ts                     # novo: contagem, fontes visíveis, mudança por fonte
├── points/lightContributions.ts      # `light_incoming` sobre `light_source`; o desenho pela forma
├── points/lighting.ts
├── sky/Sky.ts · sky/SkyFlow.ts       # o sol lido na GPU; o disco de uma declaração só
├── environment/                      # o mapa de ambiente como luz ambiente pré-filtrada
└── reference/lightSource.ts          # novo: ângulo sólido, interseção e amostra por forma (f64)

src/elements/lighting/
├── LightStateFlow.ts                 # novo
├── refraction/                       # a regra de vagas; os registros em série; o recálculo; sem luz própria
├── areaShadow/                       # a amostragem pela forma
├── caustics/                         # a emissão pela forma
├── emitters/                         # novo: a lista de emissores e a amostragem deles
├── GlobalIllumination.ts · ProbeFlow.ts
└── reference/pathTracer.ts           # as formas e os emissores de malha

src/elements/gpu/wgsl/
├── lighting/light_source.wgsl        # novo
├── lighting/light_choose.wgsl        # novo (sai de `ray_direct`)
├── lighting/light_direct.wgsl        # novo: a amostragem múltipla num nó
├── lighting/light_state.wgsl         # novo
├── media/medium_phase.wgsl · media/medium_light.wgsl   # novos
├── math/closure_area.wgsl            # o recorte pela forma
├── raytrace/ray_direct.wgsl · raytrace/ray_wave.wgsl
├── refraction/*.wgsl · gi/*.wgsl · caustics/*.wgsl · area_shadow/*.wgsl · clouds/cloud_light*.wgsl
└── sky/sky.wgsl

src/elements/render/Renderer.ts       # os orçamentos por perfil
src/presentation/resources/ToneMapping.ts · src/presentation/flows/PostFlow.ts   # a exposição automática
src/__smokes__/                       # lighting, refraction, globalIllumination, fog, caustics, clouds, sky, hdr
```

**Structure Decision**: o que é da fonte fica em `elements/scene` (onde as luzes já estão); o que é do transporte, em
`elements/lighting` e nos WGSL de `lighting/` e `media/`. Cada sistema continua na sua pasta e perde o código de luz
próprio para os módulos comuns.

## Fases

Cada fase fecha com os testes dela verdes e os existentes sem regressão; as ligações por estágio são registradas antes
e depois.

| Fase | Entrega                                                                                                         | Histórias | Depende de |
| ---- | --------------------------------------------------------------------------------------------------------------- | --------- | ---------- |
| A    | `source`, `light_source`, `AreaLight`, `LightState` (contagem e detector), orçamentos no perfil                 | US2, US4  | —          |
| B    | A luz de área pela área em todo sistema; a sombra de área pela forma                                            | US1       | A          |
| C    | A fonte vista por raio, o disco do sol no ambiente, a amostragem múltipla; saem as funções próprias             | US1, US3  | B          |
| D    | A regra de vagas (lobos delta sem sorteio)                                                                      | US3       | C          |
| E    | Os caminhos guardados em série 037 e o recálculo da luz; o estado temporal da refração e das cáusticas no canal | US4       | A, C       |
| F    | A superfície emissora como fonte                                                                                | US2       | C          |
| G    | `medium_phase`, `medium_light`; as outras fontes nas nuvens                                                     | US6       | B          |
| H    | As cáusticas pela forma de fonte                                                                                | US6       | A          |
| I    | O sol declarado uma vez; o mapa de ambiente como luz; a exposição automática; os tetos de valor                 | US5       | C          |
| J    | A GI pelo perfil; as cenas do app sem os contornos; docs                                                        | US7       | todas      |

## Fora do escopo do plano

- A lista de luzes por região da tela para o desenho (prometida num comentário para a 013): o desenho segue
  percorrendo as luzes vivas.
- As fontes como instâncias da estrutura de raios (alternativa de R4).
- A extração do sol de um mapa de ambiente e os fótons de ambiente e de emissores (R12, R13).
- A pré-exposição do alvo da cena (R14), salvo se a classificação dos tetos a exigir.

## Complexity Tracking

| Observação                                                       | Por que é preciso                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| ---------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A interseção com as fontes por laço, não pela estrutura de raios | Os kernels de traçado não têm folga de ligações; os de luz já ligam o pool. O laço é sobre as fontes visíveis, com teto do perfil (R4)                                                                                                                                                                                                                                                                                                                                                                                                                     |
| Estado temporal da refração fora do canal 037                    | `refraction_stamps`, `refraction_blocks` e `refraction_ends` contrariam o princípio VII; a T047 os migra (a forma está em decisão: as séries por páginas, uma para cada, levariam o fechamento da cadeia a 11 ligações de storage, acima do Chrome; a proposta é um buffer só, com seções)                                                                                                                                                                                                                                                                 |
| O `hash` das cáusticas fora do canal 037 (exceção, T050)         | Cache de irradiância por célula do espaço do mundo: o corte de câmera, o evento que a série invalida, não o torna inválido; a mudança da cena já é tratada pela média móvel com decaída, pela célula sem fótons que vai a zero e pelo recomeço com o `hash` três quartos cheio. Medido: `ripple` do smoke `caustics` (a água mudando a cada quadro contra a referência, `caustics-temporal`) passa. Como série por páginas, todo leitor (o desenho, os acertos de raio, a luz rebatida) ligaria os carimbos e o relógio dela sem invalidação que lhe sirva |
