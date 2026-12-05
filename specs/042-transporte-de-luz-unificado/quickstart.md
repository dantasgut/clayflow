# Quickstart: conferir o transporte de luz unificado

**Spec**: [spec.md](./spec.md) · **Plano**: [plan.md](./plan.md)

Os testes de navegador usam a GPU: um caso por vez, sem tela, com prazo; conferir processos presos depois de cada
execução (a regra de segurança da GPU do projeto).

## 1. Testes de unidade (sem GPU)

```sh
npx vitest run src/elements/scene src/elements/lighting src/elements/raytrace src/presentation/flows
```

Cobrem: o empacotamento de `source`, o módulo da fonte contra a referência f64, os pesos da amostragem múltipla, a
regra de vagas, o `LightState`, os laços com teto e as ligações por estágio.

## 2. A mesma fonte em todo sistema (US1, US2)

```sh
npm run smoke -- refraction --headless --query case=disc-light
npm run smoke -- refraction --headless --query case=sphere-light
npm run smoke -- refraction --headless --query case=source-seen
npm run smoke -- refraction --headless --query case=source-through-glass
npm run smoke -- globalIllumination --headless --query case=area-by-area
npm run smoke -- globalIllumination --headless --query case=emitter-direct
```

Esperado: a luz no chão vista direto, por espelho e por vidro a ≤ 3 % da referência por região; o emissor ilumina
com sombra.

## 3. Faíscas estáveis e as fontes mudando (US3, US4)

```sh
npm run smoke -- refraction --headless --query case=gems-still
npm run smoke -- refraction --headless --query case=gems-turning
npm run smoke -- refraction --headless --query case=lights-turning
npm run smoke -- globalIllumination --headless --query case=lights-turning
```

Esperado: com tudo parado, menos de 0,1 % dos pixels das gemas muda mais de 2 % entre quadros; com as fontes
girando, cada quadro a ≤ 3 % da cena parada naquele estado.

No app (`claflow-web`, porta 5184): `vitrine-gemas`, o tempo andando, a câmera livre parada; quadros seguidos
ampliados 4 vezes — sem grade, sem pente, sem vibração, sem pontos que trocam.

## 4. Meios, cáusticas, céu e exposição (US5, US6)

```sh
npm run smoke -- fog --headless --query case=area-beam
npm run smoke -- caustics --headless --query case=spot
npm run smoke -- caustics --headless --query case=area
npm run smoke -- clouds --headless --query case=local-light
npm run smoke -- sky --headless --query case=sun-once
npm run smoke -- hdr --headless --query case=auto-exposure
```

## 5. Sem regressão e tempo

Os casos existentes de `refraction`, `lighting`, `globalIllumination`, `giNoise`, `fog`, `caustics`, `sky`, `clouds`,
`materials` e `hdr`, um por vez.

Tempo: a vitrine das gemas em 1280 × 720 pelo contador do painel, com a refração ligada e desligada (referência de
2026-11-25: ~55 ms e ~21 ms).

## 6. Cenas do app sem os contornos (US7)

Conferir por quadro, contra a versão de hoje: `vitrine-gemas` e `vitrine-metais` (luz esférica com sombra no lugar
dos painéis de faísca), `pele-rosto` (painéis com sombra), `materiais-relevo` (uma direcional para o sol), as cenas
das nuvens (exposição automática, sem a tabela), `agua` (o filtro e a dispersão ligados).
