import { AlphaSource } from "./alpha-source";
import { definePluginApp, type BbNavigate } from "@get-bb/plugin-sdk/app";
import { IntentTabsOverlay, visibleIntentTabAt } from "./intent-tabs";
import { askForNewThread, navigatorSelected } from "./active-intent";
import { NavigatorPanel, NavigatorTree, useNavigatorTitle } from "./navigator";
import { desktopPlatform, intentTabCommands, newThreadCommand } from "./intent-tab-commands";
import { IntentComposer } from "./intent-composer";
import { ProjectFilesOverlay } from "./project-files";
import { UsageGaugesOverlay } from "./usage-gauges";
import { SearchPanel, useSearchPageTitle } from "./search-page";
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

  app.commands.register(newThreadCommand<BbNavigate>((navigate) => {
    // Without a ticket on screen, as in Classic BB or when Duet is offline, BB's own page is the way in.
    if (!askForNewThread()) navigate.toCompose();
  }, () => !navigatorSelected()));

  app.slots.navPanel({
    id: "new-thread",
    title: "New thread",
    icon: "Zap",
    path: "new-thread",
    experimental_hideFromNavigation: true,
    component: IntentComposer,
  });
  app.slots.navPanel({
    id: "navigator",
    title: "New workspace",
    icon: "AppWindow",
    path: "navigator",
    experimental_hideFromNavigation: true,
    experimental_sidebar: NavigatorTree,
    experimental_usePageTitle: useNavigatorTitle,
    component: NavigatorPanel,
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
  app.slots.navPanel({
    id: "search",
    title: "Search",
    icon: "Search",
    path: "search",
    experimental_hideFromNavigation: true,
    experimental_usePageTitle: useSearchPageTitle,
    component: SearchPanel,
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
