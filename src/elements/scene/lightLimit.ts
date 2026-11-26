import { sharedConstant } from '../../scene/shaders/SharedConstant';

/**
 * Teto de luzes do laço por pixel (spec 011, R7): slots do pool `Light` acima dele não iluminam (aviso único). A 013 troca
 * o laço pela lista por cluster.
 */
export const LIGHT_LIMIT = sharedConstant('LIGHT_LIMIT', 1024, 'u32');
