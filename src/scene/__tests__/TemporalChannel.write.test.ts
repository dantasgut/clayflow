/**
 * A série que gira na gravação anunciada (spec 043): o produtor que grava só às vezes — a geometria que para de se
 * deformar — deixa a fatia atual com o valor mais recente, e o quadro anterior é a própria atual nos quadros sem
 * gravação.
 */
import { describe, expect, it } from 'vitest';
import { TemporalChannel } from '../systems/TemporalChannel';
import { channelSourceOf, previousSourceOf } from '../systems/flowBinding/channelBinding';

const stamp = (frame: number) => ({ frame, elapsed: frame / 60 });

function channel(): TemporalChannel {
    const c = new TemporalChannel('Geometria.vertices', 2, undefined, undefined, 'write');
    c.replaceSlices([{}, {}]);
    return c;
}

describe('a série que gira na gravação anunciada (spec 043)', () => {
    it('gira na primeira marca do quadro, não no início do seguinte', () => {
        const c = channel();
        c.advance(1);
        expect(c.head).toBe(0);
        c.markWritten(stamp(1));
        expect(c.head).toBe(1);
        // Uma segunda marca no mesmo quadro não gira de novo.
        c.markWritten(stamp(1));
        expect(c.head).toBe(1);
        // O quadro seguinte sem gravação: nada gira.
        c.advance(2);
        expect(c.head).toBe(1);
        c.advance(3);
        expect(c.head).toBe(1);
        c.markWritten(stamp(3));
        expect(c.head).toBe(0);
    });

    it('o quadro anterior: a fatia que era atual no quadro gravado, a própria atual nos quadros parados', () => {
        const c = channel();
        c.advance(1);
        c.markWritten(stamp(1));
        c.advance(2);
        c.markWritten(stamp(2));
        expect(c.previousLag()).toBe(1);
        c.advance(3);
        expect(c.previousLag()).toBe(0);
        // A fonte do anterior acompanha: no quadro gravado, a outra fatia; no parado, a atual.
        const current = channelSourceOf(c, 'v');
        const previous = previousSourceOf(c, 'v');
        expect(previous.head).toBe(current.head);
        c.advance(4);
        c.markWritten(stamp(4));
        expect(previous.head).toBe((current.head + 1) % 2);
        expect(previous).not.toBe(current);
    });

    it('os carimbos: a atual vale desde a primeira gravação, a anterior desde a segunda', () => {
        const c = channel();
        c.advance(1);
        expect(c.stamp(0)).toBeUndefined();
        c.markWritten(stamp(1));
        expect(c.stamp(0)?.frame).toBe(1);
        expect(c.stamp(1)).toBeUndefined();
        c.advance(2);
        expect(c.age(0)).toBe(1);
        c.markWritten(stamp(2));
        expect(c.stamp(1)?.frame).toBe(1);
        c.invalidate();
        expect(c.stamp(0)).toBeUndefined();
    });

    it('a série que gira por quadro segue como era: o anterior é sempre a fatia de atraso 1', () => {
        const c = new TemporalChannel('Alvo.cor', 2);
        c.replaceSlices([{}, {}]);
        c.advance(1);
        c.markWritten(stamp(1));
        expect(c.head).toBe(0);
        expect(c.previousLag()).toBe(1);
        c.advance(2);
        expect(c.head).toBe(1);
    });
});
