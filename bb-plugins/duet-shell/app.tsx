import { AlphaSource } from "./alpha-source";
import { definePluginApp } from "@get-bb/plugin-sdk/app";
import { IntentTabsOverlay, visibleIntentTabAt } from "./intent-tabs";
import { desktopPlatform, intentTabCommands } from "./intent-tab-commands";
import { IntentComposer } from "./intent-composer";
import { ProjectFilesOverlay } from "./project-files";
import { UsageGaugesOverlay } from "./usage-gauges";
import {
  FileViewerPanel,
  WebViewerPanel,
  useFilePageTitle,
  useWebPageTitle,
} from "./workspace-viewers";

export default definePluginApp((app) => {
  for (const command of intentTabCommands(visibleIntentTabAt, desktopPlatform())) {
    app.commands.register(command);
  }

  app.slots.navPanel({
    id: "new-thread",
    title: "New thread",
    icon: "Zap",
    path: "new-thread",
    experimental_hideFromNavigation: true,
    component: IntentComposer,
  });
  app.slots.fileOpener({ id:"alpha-source", title:"Duet: location in source", extensions:[], component:AlphaSource });
  app.slots.navPanel({
    id: "file-viewer",
    title: "File",
    icon: "File",
    path: "file",
    experimental_hideFromNavigation: true,
    experimental_usePageTitle: useFilePageTitle,
    component: FileViewerPanel,
  });
  app.slots.navPanel({
    id: "web-viewer",
    title: "Web",
    icon: "Globe",
    path: "web",
    experimental_hideFromNavigation: true,
    experimental_usePageTitle: useWebPageTitle,
    component: WebViewerPanel,
  });
  // Always mounted; renders Project Files + Web Pages into the sidebar through a portal.
  app.slots.experimental_appOverlay({
    id: "project-files",
    component: ProjectFilesOverlay,
  });
  app.slots.experimental_appOverlay({
    id: "intent-tabs",
    component: IntentTabsOverlay,
  });
  // Always mounted; renders provider usage gauges into the sidebar footer through a portal.
  app.slots.experimental_appOverlay({
    id: "usage-gauges",
    component: UsageGaugesOverlay,
  });
});
