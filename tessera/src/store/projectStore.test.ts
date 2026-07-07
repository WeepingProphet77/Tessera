import { describe, it, expect, beforeEach } from 'vitest';
import { useProjectStore } from './projectStore';
import { createEmptyProject } from '../schema/project';

const reset = () => useProjectStore.getState().clearProject();

describe('projectStore', () => {
  beforeEach(reset);

  it('starts with a valid empty project and not dirty', () => {
    const { project, dirty } = useProjectStore.getState();
    expect(project.format).toBe('tessera-project');
    expect(project.members).toEqual([]);
    expect(dirty).toBe(false);
  });

  it('setMeta patches metadata and marks dirty', () => {
    useProjectStore.getState().setMeta({ name: 'Bridge Girder', engineer: 'JD' });
    const { project, dirty } = useProjectStore.getState();
    expect(project.meta.name).toBe('Bridge Girder');
    expect(project.meta.engineer).toBe('JD');
    expect(dirty).toBe(true);
  });

  it('markSaved clears the dirty flag', () => {
    useProjectStore.getState().setMeta({ name: 'X' });
    expect(useProjectStore.getState().dirty).toBe(true);
    useProjectStore.getState().markSaved();
    expect(useProjectStore.getState().dirty).toBe(false);
  });

  it('loadProject replaces the project and is not dirty', () => {
    const loaded = createEmptyProject('9.9.9', new Date('2026-01-01T00:00:00Z'));
    loaded.meta.name = 'Loaded';
    useProjectStore.getState().loadProject(loaded);
    const { project, dirty } = useProjectStore.getState();
    expect(project.meta.name).toBe('Loaded');
    expect(project.appVersion).toBe('9.9.9');
    expect(dirty).toBe(false);
  });

  it('clearProject resets to a fresh empty project', () => {
    useProjectStore.getState().setMeta({ name: 'Dirty' });
    useProjectStore.getState().clearProject();
    const { project, dirty } = useProjectStore.getState();
    expect(project.meta.name).toBe('Untitled Project');
    expect(dirty).toBe(false);
  });

  it('starts with exactly one active member', () => {
    const { project } = useProjectStore.getState();
    expect(project.memberDesigns).toHaveLength(1);
    expect(project.activeMemberId).toBe(project.memberDesigns[0].id);
  });

  it('setDesign patches only the active member', () => {
    const s = useProjectStore.getState();
    const firstId = s.project.memberDesigns[0].id;
    const secondId = s.addMember(); // now active
    s.setDesign({ name: 'Second member', h: 30 });
    const { project } = useProjectStore.getState();
    const first = project.memberDesigns.find((m) => m.id === firstId)!;
    const second = project.memberDesigns.find((m) => m.id === secondId)!;
    expect(second.design.name).toBe('Second member');
    expect(second.design.h).toBe(30);
    expect(first.design.name).not.toBe('Second member'); // untouched
  });

  it('addMember appends a member, activates it, and returns its id', () => {
    const id = useProjectStore.getState().addMember();
    const { project, dirty } = useProjectStore.getState();
    expect(project.memberDesigns).toHaveLength(2);
    expect(project.activeMemberId).toBe(id);
    expect(dirty).toBe(true);
  });

  it('selectMember switches the active member', () => {
    const s = useProjectStore.getState();
    const firstId = s.project.memberDesigns[0].id;
    s.addMember(); // active is now the new one
    s.selectMember(firstId);
    expect(useProjectStore.getState().project.activeMemberId).toBe(firstId);
  });

  it('removeMember drops a member and reselects when the active one is removed', () => {
    const s = useProjectStore.getState();
    const firstId = s.project.memberDesigns[0].id;
    const secondId = s.addMember(); // active = second
    s.removeMember(secondId);
    const { project } = useProjectStore.getState();
    expect(project.memberDesigns).toHaveLength(1);
    expect(project.activeMemberId).toBe(firstId);
  });

  it('removeMember keeps at least one member', () => {
    const s = useProjectStore.getState();
    const onlyId = s.project.memberDesigns[0].id;
    s.removeMember(onlyId);
    expect(useProjectStore.getState().project.memberDesigns).toHaveLength(1);
  });

  it('seeds one Vierendeel panel and persists edits to the active one', () => {
    const s = useProjectStore.getState();
    expect(s.project.vierendeelPanels).toHaveLength(1);
    expect(s.project.activeVierendeelId).toBe(s.project.vierendeelPanels[0].id);
    s.setVierendeelPanel({ width: 300, cols: 3 });
    const { project, dirty } = useProjectStore.getState();
    expect(project.vierendeelPanels[0].panel.width).toBe(300);
    expect(project.vierendeelPanels[0].panel.cols).toBe(3);
    expect(dirty).toBe(true);
  });

  it('adds, selects, and removes Vierendeel panels (keeps at least one)', () => {
    const s = useProjectStore.getState();
    const firstId = s.project.vierendeelPanels[0].id;
    const secondId = s.addVierendeelPanel();
    expect(useProjectStore.getState().project.vierendeelPanels).toHaveLength(2);
    expect(useProjectStore.getState().project.activeVierendeelId).toBe(secondId);
    s.selectVierendeelPanel(firstId);
    expect(useProjectStore.getState().project.activeVierendeelId).toBe(firstId);
    s.removeVierendeelPanel(secondId);
    expect(useProjectStore.getState().project.vierendeelPanels).toHaveLength(1);
    s.removeVierendeelPanel(firstId); // refuses to remove the last one
    expect(useProjectStore.getState().project.vierendeelPanels).toHaveLength(1);
  });
});

describe('load case & combination actions (spec §8)', () => {
  beforeEach(() => {
    useProjectStore.getState().clearProject();
  });

  it('setLoadCases replaces the catalog and marks dirty', () => {
    const s = useProjectStore.getState();
    s.setLoadCases([...s.project.loadCases, { id: 'lc-x', name: 'Drift snow', type: 'S' }]);
    const after = useProjectStore.getState();
    expect(after.project.loadCases.some((c) => c.id === 'lc-x')).toBe(true);
    expect(after.dirty).toBe(true);
  });

  it('removeLoadCase refuses the protected Dead case', () => {
    expect(useProjectStore.getState().removeLoadCase('lc-dead')).toBe(-1);
    expect(useProjectStore.getState().project.loadCases.some((c) => c.id === 'lc-dead')).toBe(true);
  });

  it('removeLoadCase cascades member loads referencing the case', () => {
    const s = useProjectStore.getState();
    // Default member seeds a live-case load; count then cascade-delete it.
    expect(s.countLoadsForCase('lc-live')).toBeGreaterThan(0);
    const removed = s.removeLoadCase('lc-live');
    expect(removed).toBeGreaterThan(0);
    const after = useProjectStore.getState().project;
    expect(after.loadCases.some((c) => c.id === 'lc-live')).toBe(false);
    expect(after.memberDesigns.every((m) => m.design.loads.every((ld) => ld.caseId !== 'lc-live'))).toBe(true);
  });

  it('setLoadCombos replaces the catalog (e.g. disabling a built-in)', () => {
    const s = useProjectStore.getState();
    s.setLoadCombos(s.project.loadCombos.map((c) => (c.id === 'combo-u1' ? { ...c, enabled: false } : c)));
    expect(useProjectStore.getState().project.loadCombos.find((c) => c.id === 'combo-u1')?.enabled).toBe(false);
  });
});
