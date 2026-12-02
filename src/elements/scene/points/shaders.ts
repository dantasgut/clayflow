import { wgslModule } from '../../../scene/shaders/WgslModule';
import { constants, shadowVirtual } from '../../gpu/shaders/math';
import shadowVirtualReadSource from '../../gpu/wgsl/math/shadow_virtual_read.wgsl?raw';
import shadowVirtualThicknessSource from '../../gpu/wgsl/math/shadow_virtual_thickness.wgsl?raw';
import shadowVirtualRequestSource from '../../gpu/wgsl/math/shadow_virtual_request.wgsl?raw';
import { lightViewAtlasResource, shadowRequestsResource } from '../resources';

/** A leitura do mapa que projeta (T060h): a tabela e a penumbra pelo atlas em buffer (`light_view_atlas`). */
export const shadowVirtualRead = wgslModule({
    name: 'shadow_virtual_read',
    source: shadowVirtualReadSource,
    requires: [constants, shadowVirtual, lightViewAtlasResource],
});

/**
 * A espessura do corpo entre a luz e um ponto pelo mapa que projeta (spec 011, T113): da primeira superfície que a luz
 * vê até o ponto, e a inclinação dessa superfície — a luz que atravessa as partes finas de um material com
 * subsuperfície.
 */
export const shadowVirtualThickness = wgslModule({
    name: 'shadow_virtual_thickness',
    source: shadowVirtualThicknessSource,
    requires: [shadowVirtual, shadowVirtualRead],
});

/** O pedido de páginas de um ponto (spec 042, T086): a escrita na fatia de agora da série dos pedidos do atlas. */
export const shadowVirtualRequest = wgslModule({
    name: 'shadow_virtual_request',
    source: shadowVirtualRequestSource,
    requires: [shadowVirtual, shadowRequestsResource],
});
