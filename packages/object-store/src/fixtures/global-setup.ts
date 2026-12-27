import type { TestProject } from 'vitest/node';
import { startGarage } from './garage.ts';

export default async function setup(project: TestProject) {
  const { config, container } = await startGarage();
  project.provide('garage', config);
  return async () => {
    await container.stop();
  };
}
