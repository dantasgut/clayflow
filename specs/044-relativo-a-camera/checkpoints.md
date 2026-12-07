# Pontos de controle da 044

## 2026-12-07 — spec, plano e tarefas

- O usuário: "Pode começar" (item 2 da fila). Ramo `feature/044-relativo-a-camera` do `develop` em `43347f7c`.
- Levantamento por leitura do estado (posições, câmera, profundidade, física, o que depende da coordenada absoluta).
- Spec `30236f5b`, plano `41972703`, tarefas `effd0c3f` (66 em 11 fases).
- Decidido no plano (research.md): bloco de 1024 m; divisão no empacotamento; composição relativa à câmera com o
  deslocamento exato da câmera para o quadro anterior; dupla precisão emulada numa invocação da GPU por quadro para os
  índices absolutos; profundidade `depth32float` invertida com o longe infinito; física com bloco por corpo rígido e
  âncora por domínio; as vistas com atlas de sombra único e malha adaptativa única.

## 2026-12-07 — fase 1: a referência

**Feito**

- O smoke `farOrigin` com os cinco casos (imagem, tremor, travessia, profundidade, trajetória), motor contra motor.
- Rodado na partida (`baseline.md`): todos os casos longe da origem falham, como esperado. A 10^7 m a caixa do caso do
  tremor nem aparece; a imagem difere em quase todos os pixels; a trajetória erra 45 cm em 1,5 s. Perto da origem, a
  profundidade de hoje já perde a 1 km: a placa de trás, 1 cm atrás, aparece inteira.
- As medidas de GPU e CPU da partida: a árvore é a mesma do fechamento da 043, medida hoje; reusada sem medir de novo.

**Tentado e desfeito**

- A primeira medida do tremor dava 0,12 px: o critério contava como "claro" o fundo inteiro. Passou a contar o que
  difere do fundo; a profundidade passou a exigir que a placa da frente apareça (sem isso, "zero pixels da de trás"
  não provava nada).

**A seguir**: fase 2, a profundidade invertida.

## 2026-12-07 — fase 2: a profundidade invertida

**Feito**

- A projeção perspectiva invertida com o longe infinito (`z_ndc = near / distância`); a ortográfica invertida finita. O
  `far` da câmera saiu da projeção e ficou como alcance (a névoa em froxels, a extensão das sombras).
- `depth32float` nos alvos do quadro, no `RenderTarget`, na refração e na subsuperfície; comparações `greater` e
  `greater-equal`; limpeza em 0; o fundo desenhado na profundidade 0.
- A hierarquia de profundidade do recorte guarda o mais longe pelo mínimo; o teste de oclusão e o das partículas pela
  maior profundidade da caixa; a folga do recorte passou a relativa (a precisão do ponto flutuante é relativa). A
  referência da CPU (`drawCull.ts`) e o smoke `drawCulling` acompanham.
- Os testes de céu (profundidade 0), as folgas das comparações com a profundidade da cena (relativas), o alcance da
  névoa (o mínimo por `atomicMin`), as direções do céu pela diferença homogênea (o longe é um ponto no infinito), a
  reprojeção do fundo no antisserrilhado temporal pela direção, e a distância do fundo guardada no histórico (1e9 m no
  lugar do plano distante).
- As contas da projeção dos smokes (`antialiasing`, `bigMesh`, `transforms`, `shaderLibrary`) pela projeção nova.

**Medido**

- `farOrigin` `profundidade` na origem: as placas a 1 cm de distância ficam certas a 10 m, 1 km e 10 km (antes, a de
  trás aparecia inteira a 1 km e a 10 km). A 10^7 m o caso ainda falha: é a posição (fases 3 e 4).
- Smokes sem diferença: `render` (as 8 imagens idênticas às fixtures), `drawCulling`, `particles`, `rayScene`,
  `refraction` (`sphere`, `fieldImmersed`), `antialiasing`, `shaderLibrary`, `transforms`, `bigMesh`, `lighting`,
  `globalIllumination` (`cornell`), `materials` (`sss`, `subsurface-terminator`), `clouds` (grupo com geometria:
  `fog-in-front`, `water-reflection`, `ground-shadow`, `noon`, `sunset`, `far-cloud`). `fog`: tudo passa menos o tempo
  (1,10 ms, limite 1,05), que já oscilava antes (1,22 ms no fechamento da 043; pendência da 041).
- Testes de unidade: 2606 passam.

**Tentado e desfeito**

- No primeiro `antialiasing`, o temporal apagava partículas (86,7 % da cobertura): a busca do ponto mais perto na
  vizinhança ainda procurava a menor profundidade. Corrigida para a maior; 99 %.

**A seguir**: fase 3, o bloco e a dupla precisão.
