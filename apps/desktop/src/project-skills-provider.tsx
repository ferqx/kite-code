import { createContext, type ReactNode, useEffect, useMemo, useState } from 'react';
import type { NativeSettingsRequestPort } from './native-bridge';
import type { ProjectSkills } from './skills-bridge';

type Catalogue = {
  projects?: ProjectSkills[];
  refresh: (workspaceId: string) => Promise<ProjectSkills[]>;
};
export const ProjectSkillsContext = createContext<Catalogue | undefined>(undefined);

export function ProjectSkillsProvider({
  bridge,
  generation,
  storeId,
  directoryKey,
  roots,
  revision,
  catalogueRevision = 0,
  children,
}: {
  bridge: NativeSettingsRequestPort;
  generation: number;
  storeId?: string;
  directoryKey?: string;
  roots?: { id: string; rootUri: string; name: string }[];
  revision: number;
  catalogueRevision?: number;
  children: ReactNode;
}) {
  const [snapshot, setSnapshot] = useState<{
    owner: object;
    projects: ProjectSkills[];
    roots?: Map<string, string>;
  }>();
  const owner = useMemo(() => {
    let live = false;
    let registered: Map<string, string> | undefined;
    let running = false;
    let pending = false;
    let force = false;
    let mutations = 0;
    let version = 0;
    let lastRevision: number | undefined;
    async function read(refreshWorkspace?: string, full = false) {
      if (!storeId) throw Error('native_generation_changed');
      const result = await bridge.request({
        method: 'settings.skills.projects',
        generation,
        expectedStoreId: storeId,
        ...(refreshWorkspace ? { refreshWorkspace } : {}),
        ...(full ? { force: true } : {}),
      });
      if (
        !live ||
        !result ||
        !('kind' in result) ||
        result.kind !== 'settings.skills.projects' ||
        !('projects' in result)
      )
        throw Error('skill_catalogue_changed');
      return result.projects;
    }
    async function drain() {
      if (!live || !pending || running || mutations || !storeId) return;
      running = true;
      pending = false;
      const ticket = version;
      const started = registered;
      const full = force;
      force = false;
      try {
        const projects = await read(undefined, full);
        if (ticket === version && live)
          setSnapshot((old) => ({
            owner: api,
            roots: started,
            projects: projects.map((group) => {
              const previous =
                old?.owner === api ? old.projects.find((item) => item.id === group.id) : undefined;
              return previous &&
                previous.revision === group.revision &&
                previous.name === group.name &&
                old?.roots?.get(group.id) === started?.get(group.id)
                ? previous
                : group;
            }),
          }));
      } catch {
        // A transient read failure must not clear a previously confirmed list.
      } finally {
        running = false;
        void drain();
      }
    }
    const api = {
      start() {
        live = true;
        return () => {
          live = false;
          version++;
          pending = false;
        };
      },
      sync(settings: number, currentRoots?: Map<string, string>) {
        registered = currentRoots;
        if (lastRevision !== undefined && lastRevision !== settings) force = true;
        lastRevision = settings;
        pending = true;
        void drain();
      },
      async refresh(workspaceId: string) {
        mutations++;
        version++;
        if (running) pending = true;
        try {
          const started = registered;
          const projects = await read(workspaceId);
          setSnapshot((old) => ({
            owner: api,
            roots: started,
            projects: [
              ...(old?.owner === api
                ? old.projects.filter(
                    (g) => g.id !== workspaceId && old.roots?.get(g.id) === started?.get(g.id),
                  )
                : []),
              ...projects.filter((g) => g.id === workspaceId),
            ],
          }));
          return projects;
        } finally {
          mutations--;
          void drain();
        }
      },
    };
    return api;
  }, [bridge, generation, storeId]);
  useEffect(() => owner.start(), [owner]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: directoryKey tracks the roots by value and completed runs invalidate configuration.
  useEffect(() => {
    if (!storeId || !directoryKey) return;
    const current = roots && new Map(roots.map((w) => [w.id, w.rootUri]));
    const sync = () => owner.sync(revision, current);
    sync();
    if (current?.size === 0) return;
    window.addEventListener('focus', sync);
    return () => window.removeEventListener('focus', sync);
  }, [owner, storeId, directoryKey, revision, catalogueRevision]);

  const groups = snapshot?.owner === owner && directoryKey ? snapshot.projects : undefined;
  const projects =
    roots && groups
      ? roots.flatMap((w) =>
          groups.filter((g) => g.id === w.id && snapshot?.roots?.get(g.id) === w.rootUri),
        )
      : groups;
  return (
    <ProjectSkillsContext.Provider value={{ projects, refresh: owner.refresh }}>
      {children}
    </ProjectSkillsContext.Provider>
  );
}
