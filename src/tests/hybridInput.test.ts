import { describe, expect, it } from 'vitest';
import { HybridInputController } from '../interaction/HybridInputController';
import { SelectionManager } from '../interaction/SelectionManager';

describe('HybridInputController', () => {
  it('prioritises physical mouse input and suspends gaze actions while it is active', () => {
    const hybrid = new HybridInputController();
    hybrid.setEnabled(true, 100, { x: 20, y: 30 });
    expect(hybrid.noteGaze({ x: 500, y: 400 }, true, 1800).source).toBe('mouse');
    expect(hybrid.snapshot().allowsGazeActions).toBe(false);
    const mouse = hybrid.noteMouse({ x: 100, y: 120 }, 1900);
    expect(mouse.source).toBe('mouse');
    expect(mouse.point).toEqual({ x: 100, y: 120 });
  });

  it('waits two quiet seconds and eases back to reliable gaze before allowing actions', () => {
    const hybrid = new HybridInputController();
    hybrid.setEnabled(true, 0, { x: 0, y: 0 });
    expect(hybrid.noteGaze({ x: 400, y: 300 }, true, 1999).source).toBe('mouse');
    const returning = hybrid.noteGaze({ x: 400, y: 300 }, true, 2000);
    expect(returning.source).toBe('handoff');
    expect(returning.allowsGazeActions).toBe(false);
    const gaze = hybrid.noteGaze({ x: 400, y: 300 }, true, 2320);
    expect(gaze.source).toBe('gaze');
    expect(gaze.point).toEqual({ x: 400, y: 300 });
    expect(gaze.allowsGazeActions).toBe(true);
  });

  it('does not resume gaze control from unreliable or non-finite predictions', () => {
    const hybrid = new HybridInputController();
    hybrid.setEnabled(true, 0, { x: 40, y: 50 });
    const noTracking = hybrid.noteGaze({ x: 300, y: 300 }, false, 3000);
    expect(noTracking.source).toBe('mouse');
    const invalid = hybrid.noteGaze({ x: Number.NaN, y: 300 }, true, 3100);
    expect(invalid.source).toBe('mouse');
    expect(invalid.allowsGazeActions).toBe(false);
  });

  it('fills and completes normal dwell from mouse hover without requiring gaze calibration', () => {
    const selection = SelectionManager.getInstance();
    selection.reset();
    const previousDuration = selection.getDwellEngine().getDwellDuration();
    const previousMethod = selection.getSelectionMethod();
    selection.setSoundFeedback(false);
    selection.setSelectionMethod('blink');
    selection.getDwellEngine().setDwellDuration(400);
    let selected = 0;
    let progress = 0;
    const stop = selection.getDwellEngine().subscribe(update => { progress = update.progress; });
    const element = {
      getBoundingClientRect:()=>({left:0,top:0,right:100,bottom:100,width:100,height:100}),
      setAttribute:()=>{}, removeAttribute:()=>{},
    } as unknown as HTMLElement;
    selection.registerTarget({id:'mouse-target',element,rect:{} as DOMRect,onSelect:()=>selected++,label:'Mouse target'});

    selection.updateMouse({x:50,y:50},0);
    selection.updateMouse({x:50,y:50},200);
    expect(progress).toBeCloseTo(.5);
    selection.updateMouse({x:50,y:50},400);
    expect(selected).toBe(1);

    stop();
    selection.reset();
    selection.getDwellEngine().setDwellDuration(previousDuration);
    selection.setSelectionMethod(previousMethod);
    selection.setSoundFeedback(true);
  });
});
