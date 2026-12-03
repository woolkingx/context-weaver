import { produce as produceRules, inputManifest as rulesInput } from '../rule/rule-producer.mjs';
import { produce as produceSkills, admitInput as skillsInput, SKILLS_PRODUCER_GENERATION } from '../skill/skill-producer.mjs';
import { produce as produceHandbook, inputManifest as handbookInput } from '../handbook/handbook-producer.mjs';
import { CODEBASE_OWNER_DEFINITION } from '../codebase/producers/codebase-loader.mjs';

export const PERSISTENT_OWNER_DEFINITIONS = new Map([
  ['rules', {
    name: 'rules',
    producerGeneration: 'rules-file-v1',
    async admit({ root }) {
      return { manifest: await rulesInput(root, 'rules-file-v1') };
    },
    async build({ root }) {
      return produceRules(root);
    },
  }],
  ['skills', {
    name: 'skills',
    producerGeneration: SKILLS_PRODUCER_GENERATION,
    async admit({ root, config }) {
      return skillsInput({ root, config });
    },
    async build(payload) {
      return produceSkills(payload);
    },
  }],
  ['handbook', {
    name: 'handbook',
    producerGeneration: 'handbook-file-v2',
    async admit({ root }) {
      return { manifest: await handbookInput(root, 'handbook-file-v2') };
    },
    async build({ root }) {
      return produceHandbook(root);
    },
  }],
  ['codebase', CODEBASE_OWNER_DEFINITION],
]);
