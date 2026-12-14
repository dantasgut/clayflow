import { wgslModule, type WgslModule } from '../../../scene/shaders/WgslModule';
import type { WgslResource } from '../../../scene/shaders/WgslResource';
import componentLabelSource from '../../gpu/wgsl/math/component_label.wgsl?raw';

/**
 * A rotulagem por componente conexo (`component_label.wgsl`; spec 046, R12; spec 045, T091) instanciada sobre os
 * rótulos `label` (`atomic<u32>`) e a cópia deles `before` (`u32`), com as funções `${prefix}_label_*`: a mesma conta
 * das ilhas dos corpos rígidos e dos pedaços dos corpos que partem.
 */
export function componentLabel(
    prefix: string,
    label: WgslResource,
    before: WgslResource,
): WgslModule {
    return wgslModule({
        name: `component_label_${prefix}`,
        source: componentLabelSource
            .replaceAll('{{P}}', prefix)
            .replaceAll('{{LABEL}}', label.name)
            .replaceAll('{{BEFORE}}', before.name),
        requires: [label, before],
    });
}
