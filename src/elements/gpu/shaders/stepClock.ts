import { wgslModule } from '../../../scene/shaders/WgslModule';
import { timeResource } from '../../scene/resources';
import stepClockSource from '../wgsl/kernels/step_clock.wgsl?raw';

/**
 * O relógio dos passos da física nos kernels (spec 042): o tempo de cada passo e de cada substep do quadro pelo relógio da
 * cena (`time_step`, `time_substep_dt`, `time_substep`). Os solvers o usam no lugar de um tempo escrito pela CPU a cada
 * iteração.
 */
export const stepClock = wgslModule({
    name: 'step_clock',
    source: stepClockSource,
    requires: [timeResource],
});
