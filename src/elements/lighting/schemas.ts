import { FieldType } from '../../scene/descriptors/FieldType';
import { StructSchema } from '../../scene/descriptors/StructSchema';

/** Sondas por cascata em cada eixo (x, y, z). */
export const GI_GRID = [16, 8, 16] as const;
/** Cascatas no máximo. */
export const GI_MAX_CASCADES = 4;
/** Sondas no máximo (todas as cascatas). */
export const GI_MAX_PROBES = GI_GRID[0] * GI_GRID[1] * GI_GRID[2] * GI_MAX_CASCADES;
/** Texels por lado do mapa octaédrico de irradiância (e de radiância especular), sem a borda. */
export const GI_IRRADIANCE_TEXELS = 8;
/** Textura do estado das sondas (duas texels por sonda, 128 sondas por linha). */
export const GI_PROBE_TEXTURE_SIZE = [256, GI_MAX_PROBES / 128] as const;
/** Texels por lado do mapa octaédrico de visibilidade, sem a borda. */
export const GI_VISIBILITY_TEXELS = 16;
/**
 * Menor ladrilho de sonda de tela em pixels (R2 adendo): as texturas das sondas de tela têm um texel por ladrilho desse
 * tamanho; ladrilhos maiores usam o canto delas.
 */
export const GI_SCREEN_TILE_MIN = 4;
/**
 * Cache de irradiância nas superfícies (spec 034, T059; o cache de radiância no espaço do mundo do Lumen e do SHaRC):
 * células na própria superfície, pela posição (em níveis pela distância à câmera) e pela normal, numa tabela de
 * espalhamento com sondagem limitada. Os acertos fora da tela leem a irradiância de cada rebatimento ali, no ponto, em vez
 * das sondas do mundo (que, fora do plano da superfície, ficam mais perto ou mais longe da luz do que ela).
 */
export const GI_CACHE_CELLS = 32768;
/** Palavras de 32 bits do índice do cache por célula (chave, época, uso, normal, a célula global, o lado, o ponto nela e o nível). */
export const GI_CACHE_WORDS = 12;
/** vec4 dos valores do cache por célula (a chave e a época, o estado da resposta e 8 rebatimentos). */
export const GI_CACHE_DATA = 10;
/**
 * Células do cache atualizadas por quadro com todas as sondas de tela lançando a cada quadro (as usadas há pouco, em
 * rodízio); a fração das sondas de tela por quadro a reduz.
 */
export const GI_CACHE_BUDGET = 4096;
/** Raios por célula atualizada no máximo; metade dos raios por sonda de tela, de 2 a este. */
export const GI_CACHE_RAYS = 8;
/**
 * Teto dos raios de cada sonda de tela com o acerto guardado (spec 042, `gi_screen_kept.wgsl`): os primeiros de cada
 * vez que ela lança — com uma luz mudando, a luz é recalculada neles.
 */
export const GI_SCREEN_KEPT = 16;
/**
 * Palavras do cabeçalho de uma sonda e de um raio antes da luz nos acertos guardados (o `GI_KEPT_*` do WGSL); a luz
 * ocupa 3 palavras por rebatimento.
 */
export const GI_KEPT_HEAD = 8;
export const GI_KEPT_RAY = 12;
/**
 * Pontos de luz sorteados por quadro nas superfícies emissoras, no máximo (spec 042, R9; o `EMITTER_POINTS_LIMIT` do
 * WGSL): os registros deles na onda dos acertos da iluminação global.
 */
export const GI_EMITTER_POINTS = 1024;

/**
 * Pontos de luz refletida por quadro (spec 042, `emitters_reflected_main`): os raios lançados das fontes pontuais, de
 * foco e esféricas, cujo primeiro acerto vira um ponto de luz — depois dos das superfícies emissoras, na mesma faixa
 * da onda.
 */
export const GI_REFLECTED_POINTS = 256;

/**
 * Os pontos de luz do quadro com `emitters` instâncias de material que pode emitir: a mesma parte para cada instância
 * (todas no quadro, até `GI_EMITTER_POINTS` delas; acima, uma janela em rodízio).
 */
export function giEmitterPoints(emitters: number): number {
    if (emitters <= 0) return 0;
    if (emitters >= GI_EMITTER_POINTS) return GI_EMITTER_POINTS;
    return emitters * Math.floor(GI_EMITTER_POINTS / emitters);
}
/**
 * Quadros de resposta depois de uma luz ou da cena mudar (spec 034, T059): as sondas e o cache tomam a mudança sem
 * esperar a detecção delas; as sondas do mundo da qualidade média são atualizadas a cada 8.
 */
export const GI_CHANGE_FRAMES = 16;
/** Palavras do canal da mudança (`GlobalIllumination.change`): os quadros de resposta (as luzes vêm do `LightState`). */
export const GI_CHANGE_WORDS = 8;

/** Um vec4f do histórico das sondas de tela (o canal temporal `GlobalIllumination.screenHistory`, spec 037). */
export const GiScreenRecordSchema = new StructSchema('GiScreenRecord', { value: FieldType.vec4f });

/**
 * Um passe do filtro à-trous das sondas de tela (spec 034, T054): (passo em ladrilhos, metade lida, metade escrita,
 * 1 no último — escreve a textura do desenho). Uma região por passe, por offset dinâmico.
 */
export const GiScreenFilterStepSchema = new StructSchema(
    'GiScreenFilterStep',
    { step: FieldType.vec4u },
    { addressSpace: 'uniform' },
);

/**
 * Parâmetros da iluminação global (uniform, spec 033, R2/R5/R6): a grade (sondas por eixo, cascatas), o canto de cada
 * cascata em mundo com o espaçamento em `w`, os raios (por sonda, quadro, primeira sonda e sondas atualizadas), o
 * ajuste (histerese, vieses de normal e de vista, distância máxima), os rebatimentos e a rotação dos raios do quadro.
 */
export const GlobalIlluminationSchema = new StructSchema(
    'GlobalIllumination',
    {
        grid: FieldType.vec4u,
        cascade0: FieldType.vec4f,
        cascade1: FieldType.vec4f,
        cascade2: FieldType.vec4f,
        cascade3: FieldType.vec4f,
        rays: FieldType.vec4u,
        tuning: FieldType.vec4f,
        /** (rebatimentos, ligado, quadros que faltam da resposta a uma luz ou à cena que mudou, as cáusticas ativas na cena: as sondas não leem o especular direto de vidro e metal liso). */
        bounces: FieldType.vec4u,
        rotation0: FieldType.vec4f,
        rotation1: FieldType.vec4f,
        rotation2: FieldType.vec4f,
        /** (1, 0, 0, tempo simulado). */
        extra: FieldType.vec4f,
        /** (slots usados do pool `Light`, pontos de luz do quadro nas superfícies emissoras, 0, 0). */
        counts: FieldType.vec4u,
        /** Coleta final na tela (R2 adendo): (ladrilhos em x, em y, raios por sonda de tela, 0). A câmera ativa é `active_camera`. */
        screen: FieldType.vec4u,
        /** (período do rodízio das sondas de tela, refinamento — 2 com as sondas extras a meio ladrilho, 1 sem —, ligada, vagas das sondas extras). */
        screen1: FieldType.vec4u,
        /** (largura e altura do alvo em pixels, pixels por lado do ladrilho, histerese das sondas de tela). */
        screenSize: FieldType.vec4f,
        /** Cache de irradiância nas superfícies (T059): (células, células atualizadas por quadro, raios por célula, ligado). */
        cache: FieldType.vec4u,
        /** (lado da célula mais fina em m, distância à câmera em lados até a célula dobrar, 0, 0). */
        cacheSize: FieldType.vec4f,
        /**
         * A célula exata da câmera na grade do mundo da cascata 0 (spec 044, R4 revisto: a conta inteira de `wide_int`):
         * as células das sondas são índices globais, e os cantos das cascatas contam a partir de `cell >> c`.
         */
        cell: FieldType.vec4i,
        /** A câmera em relação ao canto da célula `cell` (m, em [0, espaçamento)). */
        cellOffset: FieldType.vec4f,
        /** A célula exata da câmera na grade do nível 0 do cache de superfície (lado `cacheSize.x`). */
        cacheCell: FieldType.vec4i,
        /** A câmera em relação ao canto da célula `cacheCell` (m). */
        cacheOffset: FieldType.vec4f,
    },
    { addressSpace: 'uniform' },
);

/**
 * Estado de uma sonda: o deslocamento da relocação (xyz) e o estado em `w` (0 ativa, 1 dentro da geometria — desligada,
 * 2 nova); `coord` = a célula de mundo que a sonda ocupa (com o endereçamento circular, a sonda que muda de célula
 * recomeça o histórico) e, em `w`, o quadro da última grande mudança.
 */
export const ProbeStateSchema = new StructSchema('ProbeState', {
    offset: FieldType.vec4f,
    coord: FieldType.vec4i,
    /** Estado da histerese adaptativa (`gi_response`): média rápida e lenta do maior canal, ruído e quadros. */
    response: FieldType.vec4f,
});
