import type {
  SkillCataloguePage,
  UserSkillCataloguePage,
  UserSkillDocument,
} from '@kite-ai/client';

// Activity records retain the ID only. Keep names aligned with the packaged catalogue.
const builtinNames = new Map([
  ['browser-use', 'browser-use'],
  ['computer-use', 'computer-use'],
  ['kite.skill-creator', 'skill-creator'],
  ['kite.skill-installer', 'skill-installer'],
  ['office.docx', 'docx'],
  ['office.pdf', 'pdf'],
  ['office.pptx', 'pptx'],
  ['office.xlsx', 'xlsx'],
]);

export function nativeBuiltinSkillName(id: string) {
  return builtinNames.get(id);
}

export function isNativeBuiltinSkill({
  id,
  source,
}: Pick<SkillCataloguePage['entries'][number], 'id' | 'source'>) {
  return source === null && builtinNames.has(id);
}

export type NativeSkillsScope = {
  generation: number;
  storeId: string;
};

export type NativeSkillEnablementRequest = {
  method: 'settings.skills.setEnabled';
  generation: number;
  expectedStoreId: string;
  skillId: string;
  revision: string;
  enabled: boolean;
};

export type ProjectSkills = {
  id: string;
  name: string;
  revision: string;
  entries: { id: string; name: string; detail?: string; enabled: boolean }[];
};
export type NativeProjectSkills = {
  kind: 'settings.skills.projects';
  projects: ProjectSkills[];
};
export type NativeSkillsRequest =
  | {
      method: 'settings.skills.document';
      generation: number;
      readId: string;
      skillId: string;
      skillVersion: string;
      revision: string;
    }
  | { method: 'settings.skills.document.close'; generation: number; readId: string }
  | {
      method: 'settings.skills.open';
      generation: number;
      readId: string;
    }
  | {
      method: 'settings.skills.next' | 'settings.skills.close';
      generation: number;
      readId: string;
    };

export type NativeSkillsPage = {
  kind: 'settings.skills.page';
  readId: string;
  scope: NativeSkillsScope;
  page: UserSkillCataloguePage;
};
export type NativeSkillDocument = {
  kind: 'settings.skills.document';
  readId: string;
  scope: NativeSkillsScope;
  document: UserSkillDocument;
};
