import { appConnectionGuides } from '@kite-ai/plugins';

// Ordinary docs do not make an integration installable. This is the subset
// implemented by the native account connection panel rather than the registry.
export const nativeCatalogueConnections = appConnectionGuides.flatMap((guide) =>
  guide.googleServices?.length ? [{ ...guide, googleServices: guide.googleServices }] : [],
);
export type NativeCatalogueConnection = (typeof nativeCatalogueConnections)[number];
