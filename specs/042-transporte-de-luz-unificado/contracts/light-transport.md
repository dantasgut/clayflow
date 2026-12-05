# Contrato: fontes de luz e transporte

**Spec**: [spec.md](../spec.md) · **Modelo**: [data-model.md](../data-model.md)

## 1. Autoria (API pública)

```ts
// As luzes de hoje continuam valendo; os parâmetros novos têm padrão que mantém o resultado.
new DirectionalLight({ direction, intensity, castShadow, angularRadius, visible });
new PointLight({ position, intensity, range, radius, castShadow, visible });
new SpotLight({ position, direction, intensity, range, innerCone, outerCone, radius, castShadow, visible });
new RectLight({ position, direction, right, size, intensity, castShadow, visible });

// Nova: a de área com a forma.
new AreaLight({ shape: 'disc', radius, position, direction, intensity, castShadow, visible });
new AreaLight({ shape: 'sphere', radius, position, intensity, castShadow, visible });
new AreaLight({ shape: 'rect', size, position, direction, right, intensity, castShadow, visible });

// O sol declarado uma vez: a mesma luz modela, faz sombra, alimenta o céu e dá o disco.
const sun = new DirectionalLight({ direction, intensity: 100_000, castShadow: true, angularRadius: 0.004675 });
new Sky({ sun });

// A emissão é do material: nenhum objeto de luz.
entity.add(new Material({ graph: /* um grafo com emissão */ }));

// A exposição automática.
app.defaults.renderer.output.data.auto = true;
app.defaults.renderer.output.data.compensation = 0; // EV somado à medida
app.defaults.renderer.output.data.range = [-20, 20]; // a faixa da exposição automática, em EV

// Os orçamentos pelo perfil; a cena só diverge declarando.
app.defaults.renderer.profile = 'high';
```

**Garantias**:

- G1. Uma luz com os parâmetros de hoje dá a imagem de hoje, dentro da tolerância dos testes existentes.
- G2. A mesma fonte dá a mesma luz e a mesma penumbra no desenho, num reflexo, através de um transmissivo, na luz
  rebatida e num meio.
- G3. Toda fonte com área e `visible` aparece em todo raio que a atinge, com oclusão pela geometria.
- G4. `visible: false`: ilumina e faz sombra, não aparece em raios.
- G5. Um material que emite ilumina com sombra sem luz declarada.
- G7. A sombra de uma fonte num ponto é a mesma no desenho, num reflexo, através de um transmissivo, na luz
  rebatida e num meio, com a penumbra pelo tamanho da fonte. O método é do motor; a cena não escolhe.
- G8. `castsShadow` de um objeto vale para todo sistema: o que não faz sombra no desenho não faz nos raios.
- G9. A água e as nuvens recebem e tapam a luz de toda fonte pelo mesmo contrato (as locais através delas, pela
  marcha; limite declarado).
- G6. O pedido que o motor não atende (forma incompatível com o tipo, fonte acima do teto do perfil) gera erro na
  criação ou o evento de aviso; nunca resultado errado em silêncio.

## 2. Eventos

| Evento              | Quando                                                         | Carga                    |
| ------------------- | -------------------------------------------------------------- | ------------------------ |
| `shadowUnavailable` | como hoje                                                      | a luz, o motivo          |
| `lightUnavailable`  | a fonte fica fora do teto de um sistema de luz (o céu, o meio) | a luz, o teto, o sistema |

Tetos que deixam uma fonte de fora (como ficou em 2026-12-02, T032), cada um com o seu aviso, uma vez por luz
enquanto ela fica de fora:

- Luzes com vista de sombra: `shadowViews` do perfil. A que passa tem a sombra por um raio por pixel
  (`shadowUnavailable`, motivo `limit`).
- Luzes de área com o canal filtrado da sombra: 4. A que passa tem a sombra por um raio por pixel
  (`shadowUnavailable`, motivo `limit`).
- Direcionais que iluminam a atmosfera do céu físico: 4, o sol do céu e as três primeiras da cena
  (`lightUnavailable`, sistema `sky`).
- Direcionais com o mapa da luz através de um meio (a água): as primeiras que o meio declara atender
  (`lightUnavailable`, sistema `medium`).

Sem aviso, porque nenhuma fonte fica de fora: acima de 8 luzes, os acertos de raio e os meios escolhem uma entre 8
candidatas pela regra comum, sem viés; as fontes vistas por raios percorrem os slots do pool (até 256); as superfícies
emissoras, até 1024 pontos de luz por quadro, em rodízio quando há mais instâncias que isso.

## 3. Pontos de cena e módulos WGSL (contrato interno da C3)

| Módulo / ponto                          | Assinatura (resumo)                                                          | Quem usa                                             |
| --------------------------------------- | ---------------------------------------------------------------------------- | ---------------------------------------------------- |
| `light_incoming(light, p)`              | como hoje (pelo centro)                                                      | quem não precisa da área                             |
| `light_source_point(light, p, u)`       | o ponto da fonte para a amostra `u`, a direção, a distância, a radiância     | acertos de raio, névoa, meio, sombra de área, fótons |
| `light_source_solid_angle(light, p)`    | o ângulo sólido da fonte vista de `p`                                        | a amostragem múltipla                                |
| `light_source_hit(light, o, d, tmax)`   | a distância do acerto e a luminância, ou nada                                | o kernel de luz da onda                              |
| `light_sources_seen(o, d, tmax)`        | a soma sobre as fontes visíveis do `LightState`                              | refração, reflexo, GI                                |
| `light_choose(…)`                       | a fonte escolhida e o peso (reamostragem), com os tetos do perfil            | acertos de raio, meios                               |
| `light_direct(c, p, n, v, …)`           | a luz direta num nó, com os pesos da amostragem múltipla                     | todo nó de caminho                                   |
| `light_visibility(i, p, n)`             | a fração da fonte `i` vista de `p` (página ou raio, escolhido pelo motor)    | todo sistema                                         |
| `light_transmission(i, p)`              | o que os meios deixam passar da fonte `i` até `p` (vistas de meio ou marcha) | todo sistema                                         |
| `light_view_request(i, p, largura)`     | pede a página da vista da fonte `i` no nível da pegada                       | o desenho, os kernels de luz dos acertos, a névoa    |
| `light_changed(i)` / `lights_changed()` | a fonte `i` (ou alguma) mudou na janela do perfil                            | todo sistema com histórico                           |
| `medium_phase(fase, cos)`               | a função de fase do meio                                                     | névoa, refração, GI, nuvens                          |
| `medium_light(p, d, fase, …)`           | a luz das fontes espalhada para `d` num ponto do meio                        | névoa, refração, GI, nuvens                          |
| `emitter_irradiance(p, n, semente)`     | a irradiância das superfícies emissoras em `p`, com raio de sombra           | as sondas de tela e o cache da GI                    |
| `scene_environment(d)`                  | como hoje, mais o disco do sol                                               | todo raio que escapa                                 |

**Regras**:

- C1. Nenhum sistema percorre o pool `Light` por conta própria para iluminar; usa os módulos acima.
- C2. Nenhum sistema guarda contagem de luzes nem detector próprios; lê o `LightState`.
- C3. Forma de fonte nova = um ramo em `light_source` e, no desenho, no recorte de `closure_area`.
- C4. Um lobo delta nunca é escolhido por sorteio; ou é seguido, ou é truncado com a energia contada.
- C5. Nenhum valor é limitado no transporte para esconder ruído; os tetos que ficam são os do formato do alvo e
  estão documentados.
- C6. Todo estado que passa de um quadro ao seguinte é série do canal 037.
- C8. Uma estrutura só de páginas por fonte: tipo de vista novo = um dado e um produtor declarados no atlas, nunca
  outra tabela, outra alocação ou outro orçamento.
- C9. Nenhum sistema traça raio de sombra para uma fonte pequena quando há página; o raio é o recurso de espera.
- C7. Todo laço sobre fontes, vagas, pontos de luz ou emissores tem teto constante (do perfil, em tempo de
  preparação do kernel).

## 4. Perfil

`RENDER_PROFILES[perfil].transport`: `pathSlots` (vagas por caminho, 5–8), `exactLights` (fontes somadas sem
escolha, 1–32), `lightCandidates` (candidatas da escolha, 1–32), `scatterSteps` (pontos de espalhamento por trecho da
refração, 1–16) e `scatterSamples` (por raio da GI, 1–8). `RENDER_PROFILES[perfil].globalIllumination` inclui
`bounces`, `cascades`, `probeSpacing` e `screenGather`. A cena diverge por `renderer.transport` e
`renderer.globalIllumination`, ou fixando o valor na `GlobalIllumination`. As fontes visíveis a raios, um teto de
fontes nas nuvens e os quadros do detector não estão no perfil: nenhum sistema os lê de lá (T013).
