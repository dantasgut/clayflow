import type { Resource } from '../../scene/contracts/Resource';
import type { EventBus } from '../../scene/events/EventBus';
import type { EntityId } from '../../scene/world/EntityId';
import type { World } from '../../scene/world/World';
import { Light } from './Light';
import {
    isShadowMediumSource,
    LightViewAtlas,
    type LightViewAtlasOptions,
    type ShadowMediumSource,
} from './LightViewAtlas';
import { ShadowMap } from './ShadowMap';
import { targetViews } from './View';

/**
 * As vistas de sombra da cena por evento (spec 013, R2/R3/R8): cada `ShadowMap` de uma luz que projeta (`castShadow`
 * ligado) vai para as vistas vivas do atlas único na ordem de entrada na cena, até o teto de vistas; o primeiro insere o
 * `LightViewAtlas` da cena e a saída do último o retira. As luzes não chamam nada: anexam o seu mapa e os eventos fazem o
 * resto (as vistas de meio — as nuvens, a água — entram do mesmo jeito, pelo que o recurso delas declara, e o atlas
 * vive enquanto houver vista de qualquer tipo; spec 042, R17) — a entrada e a saída de recursos (`resourcesChanged`), o envio do pool das luzes (`poolWritten`: a luz que
 * liga ou desliga `castShadow` em execução ganha ou libera a faixa) e a mudança dos tetos do atlas (o perfil do
 * renderizador).
 *
 * A luz que pede sombra e fica além do teto não tem vista (no desenho, a sombra dela é a de um raio por pixel: o
 * `RayShadow`, spec 042 T084) e gera `shadowUnavailable` (motivo `'limit'`), uma vez
 * enquanto espera; a faixa que outra libera é dela, na mesma ordem. `limits` dá os tetos com que o atlas é criado (os do
 * perfil do renderizador, o limite do adaptador). Devolve o cancelamento.
 */
export function shadowViewsByEvent(
    world: World,
    events: EventBus,
    limits: () => LightViewAtlasOptions = () => ({}),
): () => void {
    /** Os mapas da cena, na ordem de entrada. */
    const maps: ShadowMap[] = [];
    /** As luzes já avisadas de que estão sem sombra (enquanto esperam). */
    const warned = new Set<Light>();
    /** As direcionais já avisadas de que ficam fora do mapa da luz pelo meio (`lightUnavailable`). */
    const unlit = new Set<Light>();
    /** Os recursos com vistas de meio (as nuvens, a água; spec 042, R17), na ordem de entrada. */
    const media: (Resource & ShadowMediumSource)[] = [];
    /** As luzes da cena, na ordem de entrada (as direcionais vão às vistas de meio que as pedem). */
    const lights: Light[] = [];
    const isMedium = (r: Resource): r is Resource & ShadowMediumSource => isShadowMediumSource(r);
    let atlas: LightViewAtlas | undefined;
    for (const record of world.allRecords())
        for (const r of record.resources) {
            if (r instanceof LightViewAtlas) atlas = r;
            else if (r instanceof ShadowMap) maps.push(r);
            else if (r instanceof Light) lights.push(r);
            else if (isMedium(r)) media.push(r);
        }
    /** A luz do mapa (a da mesma entidade). */
    const lightOf = (map: ShadowMap): Light | undefined => {
        const id = world.entityIdOfResource(map);
        if (id === undefined) return undefined;
        return world.resourcesOf(id).find((r): r is Light => r instanceof Light);
    };
    let settling = false;
    let again = false;
    /**
     * As vistas vivas: os mapas das luzes que projetam, na ordem de entrada, até o teto; os demais saem (ou esperam, com
     * o aviso). O atlas entra com a primeira vista e sai sem nenhuma.
     */
    const settle = (): void => {
        // A inserção do atlas e a mudança dos tetos chegam aqui de volta: uma passada de cada vez.
        if (settling) {
            again = true;
            return;
        }
        settling = true;
        do {
            again = false;
            const casting = maps
                .map((map) => ({ map, light: lightOf(map) }))
                .filter(
                    (c): c is { map: ShadowMap; light: Light } => c.light?.data.castShadow === 1,
                );
            if (casting.length === 0 && media.length === 0) {
                for (const map of maps) atlas?.release(map);
                if (atlas !== undefined) {
                    atlas.watch(undefined);
                    if (world.entityIdOfResource(atlas) !== undefined) world.remove(atlas);
                }
                atlas = undefined;
                warned.clear();
                continue;
            }
            const created = atlas === undefined;
            const target = atlas ?? new LightViewAtlas(limits());
            atlas = target;
            target.watch(settle);
            // As primeiras, na ordem de entrada, cujas vistas somadas cabem no teto (o mapa de uma luz de foco conta uma
            // vista, o de uma pontual seis); a primeira que não cabe e as que vêm depois dela esperam.
            let room = target.data.views;
            let fit = 0;
            while (fit < casting.length && casting[fit]!.map.views.length <= room) {
                room -= casting[fit]!.map.views.length;
                fit++;
            }
            const chosen = casting.slice(0, fit);
            // Primeiro saem as que não projetam mais ou passaram do teto; depois entram as escolhidas, em ordem.
            for (const map of maps) if (!chosen.some((c) => c.map === map)) target.release(map);
            for (const { map, light } of chosen) {
                target.assign(map);
                warned.delete(light);
            }
            // As vistas de meio, cada uma com o reservatório que declara (não disputam as páginas dos opacos).
            // As luzes direcionais que cada uma atende: as primeiras da cena, na ordem de entrada (como as dos opacos).
            const directional = lights.filter((l) => l.data.kind === 0);
            for (const source of media) {
                let wanted = 0;
                for (const view of source.shadowMediumViews()) {
                    target.assignMedium(view.kind, source, view.reservoir, view.descriptors);
                    wanted = Math.max(wanted, view.directionalLights ?? 0);
                }
                target.assignMediumLights(source, directional.slice(0, wanted));
                // A direcional além do que o meio atende não tem o mapa da luz através dele: avisada uma vez enquanto
                // fica de fora.
                if (wanted === 0) continue;
                for (const light of directional.slice(0, wanted)) unlit.delete(light);
                for (const light of directional.slice(wanted)) {
                    if (unlit.has(light)) continue;
                    unlit.add(light);
                    events.emit('lightUnavailable', { light, limit: wanted, system: 'medium' });
                }
            }
            // Depois das vistas dadas: a C2 aloca o atlas já no tamanho delas.
            if (created) world.insert(target);
            for (const { light } of casting.slice(fit)) {
                if (warned.has(light)) continue;
                warned.add(light);
                events.emit('shadowUnavailable', { light, reason: 'limit' });
            }
        } while (again);
        settling = false;
    };
    const isMap = (r: Resource): r is ShadowMap => r instanceof ShadowMap;
    /**
     * As vistas do quadro mudaram (spec 044, US6): cada mapa passa a ter um referencial por vista; o da luz direcional,
     * também uma faixa por vista — sai do atlas e volta com as faixas de agora.
     */
    const resettle = (): void => {
        const count = 1 + targetViews(world).length;
        let fewer = false;
        for (const map of maps) {
            if (map.sceneViews === count) continue;
            fewer ||= count < map.sceneViews;
            atlas?.release(map);
            map.setSceneViews(count);
        }
        settle();
        // Uma vista do quadro saiu: as faixas foram refeitas (o cache delas recomeça de todo jeito) e o reservatório
        // devolve as páginas que eram dela.
        if (fewer) atlas?.fit(true);
    };
    resettle();
    const offs = [
        events.on('viewAdded', resettle),
        events.on('viewRemoved', resettle),
        events.on('resourcesChanged', (e) => {
            const removed = e.removed.filter(isMap);
            const added = e.added.filter(isMap);
            const mediaRemoved = e.removed.filter(isMedium);
            const mediaAdded = e.added.filter(isMedium);
            for (const source of mediaRemoved) {
                const i = media.indexOf(source);
                if (i >= 0) media.splice(i, 1);
                atlas?.releaseMedium(source);
            }
            media.push(...mediaAdded.filter((m) => !media.includes(m)));
            const isLight = (r: Resource): r is Light => r instanceof Light;
            const lightsRemoved = e.removed.filter(isLight);
            const lightsAdded = e.added.filter(isLight);
            for (const light of lightsRemoved) {
                const i = lights.indexOf(light);
                if (i >= 0) lights.splice(i, 1);
            }
            lights.push(...lightsAdded.filter((l) => !lights.includes(l)));
            if (
                removed.length === 0
                && added.length === 0
                && mediaRemoved.length === 0
                && mediaAdded.length === 0
                && (media.length === 0 || lightsRemoved.length + lightsAdded.length === 0)
            )
                return;
            for (const map of removed) {
                const i = maps.indexOf(map);
                if (i >= 0) maps.splice(i, 1);
                atlas?.release(map);
            }
            for (const r of e.removed) {
                if (!(r instanceof Light)) continue;
                warned.delete(r);
                unlit.delete(r);
            }
            maps.push(...added.filter((m) => !maps.includes(m)));
            resettle();
        }),
        // O pool das luzes foi enviado: alguma ligou ou desligou a sombra?
        events.on('poolWritten', (e) => {
            if (e.schema.name !== Light.schema.name) return;
            const casts = e.fields === undefined || e.fields.includes('castShadow');
            // O tipo da luz mudou: as direcionais das vistas de meio são outras.
            const kinds = e.fields === undefined || e.fields.includes('kind');
            if ((maps.length > 0 && casts) || (media.length > 0 && kinds)) settle();
        }),
    ];
    return () => {
        for (const off of offs) off();
        atlas?.watch(undefined);
    };
}

/**
 * Uma vista de sombra viva: o índice da faixa dela no atlas, o mapa, a entidade da luz que o tem e qual das vistas do
 * mapa ela é (`face`: 0 no mapa de uma vista; 0 a 5 nas faces do cubo da pontual).
 */
export interface LiveShadowView {
    readonly view: number;
    readonly map: ShadowMap;
    readonly entity: EntityId;
    readonly face: number;
    /**
     * A vista do quadro a que a faixa serve (spec 044, US6): o índice dela (0 a principal) na luz direcional, que tem
     * uma faixa por vista; `undefined` nas luzes locais, cujas faixas servem a todas as vistas.
     */
    readonly sceneView: number | undefined;
}

/**
 * As vistas de sombra vivas da cena, pela ordem das faixas no atlas (a de entrada das luzes, enquanto nenhuma sai): o que
 * os estágios de sombra e dos pedidos percorrem, no lugar de "o primeiro mapa que projeta". O mapa fora da cena (a luz
 * retirada neste quadro) não entra.
 */
export function liveShadowViews(world: World, atlas: LightViewAtlas): readonly LiveShadowView[] {
    const out: LiveShadowView[] = [];
    atlas.views.forEach((map, view) => {
        if (map === undefined) return;
        const entity = world.entityIdOfResource(map);
        if (entity === undefined) return;
        const strip = view - map.data.view;
        const faces = map.faces.length;
        out.push({
            view,
            map,
            entity,
            face: strip % faces,
            sceneView: map.perSceneView ? Math.floor(strip / faces) : undefined,
        });
    });
    return out;
}
