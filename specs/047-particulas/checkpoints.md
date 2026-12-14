# Pontos de controle da 047

## 2026-12-14 — Partida

Ramo `feature/047-particulas`, sobre o `develop` com a 045 inteira (pedido 70, `87dae471`) e a 046 (pedido 66). As
dependências da fase A estão lá: o registro por corpo e o índice dele em cada partícula (045, fase A) e a grade única
de pontos (046, fase B).

Antes de começar, a C31 da 045 foi entendida: o perfil por passe mede o PBF; o solve dele é gravado dentro do passe da
busca de vizinhos (`NS.scatter`). A viscosidade deixou de ler o material do vizinho com um material só (`9f10e4fe`).
