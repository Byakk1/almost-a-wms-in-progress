import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { RouteConfig } from '../router/routes';
import { findRouteNameByPath } from '../router/routes';
import { useTabStore } from '../store/tabs';

export interface ResolvedNavigationHierarchy {
  readonly activeLevel1: RouteConfig | null;
  readonly activeLevel2: RouteConfig | null;
  readonly tertiaryItems: readonly RouteConfig[];
  readonly activeTertiaryPath: string;
}

function getVisibleChildren(route?: RouteConfig): RouteConfig[] {
  if (!route?.routes) return [];
  return route.routes.filter((child) => !child.hideInMenu);
}

function hasDescendantPath(route: RouteConfig, targetPath: string): boolean {
  if (route.path === targetPath) return true;
  if (!route.routes) return false;
  return route.routes.some((child) => hasDescendantPath(child, targetPath));
}

function resolveHierarchyForPath(
  routes: RouteConfig[],
  pathname: string
): ResolvedNavigationHierarchy {
  for (const level1 of routes) {
    if (level1.path === pathname && !level1.routes?.length) {
      return {
        activeLevel1: level1,
        activeLevel2: null,
        tertiaryItems: [],
        activeTertiaryPath: pathname,
      };
    }

    if (level1.routes?.length) {
      for (const level2 of level1.routes) {
        if (hasDescendantPath(level2, pathname)) {
          const visibleTertiary = getVisibleChildren(level2);
          return {
            activeLevel1: level1,
            activeLevel2: level2,
            tertiaryItems: visibleTertiary,
            activeTertiaryPath: pathname,
          };
        }
      }
    }
  }

  return {
    activeLevel1: routes[0] ?? null,
    activeLevel2: null,
    tertiaryItems: [],
    activeTertiaryPath: pathname,
  };
}

interface UseNavigationSyncOptions {
  readonly visibleRoutes: RouteConfig[];
  readonly pathname: string;
  readonly navigate: (path: string) => void;
}

/**
 * Three-way synchronized navigation controller:
 * 1) Left Sidebar (strictly Level 1 + Level 2)
 * 2) Right Horizontal Tertiary Nav Bar (Level 3 items of active Level 2)
 * 3) Right Multi-Page Tabs Bar (open pages synced with URL & sidebar)
 */
export function useNavigationSync({
  visibleRoutes,
  pathname,
  navigate,
}: UseNavigationSyncOptions) {
  const addTab = useTabStore((s) => s.addTab);
  const lastVisitedByLevel2Ref = useRef<Record<string, string>>({});

  // Default: expand all Level 1 groups that have children so Level 2 menus are immediately scannable
  const [expandedLevel1Paths, setExpandedLevel1Paths] = useState<string[]>(() =>
    visibleRoutes.filter((r) => r.routes && r.routes.length > 0).map((r) => r.path)
  );

  const hierarchy = useMemo(
    () => resolveHierarchyForPath(visibleRoutes, pathname),
    [visibleRoutes, pathname]
  );

  // Sync active Level 1 expansion & remember last visited Level 3 per Level 2
  useEffect(() => {
    const { activeLevel1, activeLevel2 } = hierarchy;
    if (activeLevel1 && activeLevel1.routes?.length) {
      setExpandedLevel1Paths((prev) =>
        prev.includes(activeLevel1.path) ? prev : [...prev, activeLevel1.path]
      );
    }
    if (activeLevel2 && pathname !== '/' && pathname !== '/login') {
      lastVisitedByLevel2Ref.current[activeLevel2.path] = pathname;
    }
  }, [hierarchy, pathname]);

  const toggleLevel1Group = useCallback((level1Path: string) => {
    setExpandedLevel1Paths((prev) =>
      prev.includes(level1Path)
        ? prev.filter((p) => p !== level1Path)
        : [...prev, level1Path]
    );
  }, []);

  const openRoute = useCallback(
    (targetPath: string, title?: string) => {
      if (!targetPath || targetPath === '/' || targetPath === '/login') return;
      const tabTitle = title || findRouteNameByPath(targetPath) || '新页签';
      addTab({ key: targetPath, title: tabTitle, path: targetPath, isModified: false });
      navigate(targetPath);
    },
    [addTab, navigate]
  );

  const handleSelectLevel1Leaf = useCallback(
    (level1: RouteConfig) => {
      if (level1.routes?.length) {
        toggleLevel1Group(level1.path);
        return;
      }
      openRoute(level1.path, level1.name);
    },
    [openRoute, toggleLevel1Group]
  );

  const handleSelectLevel2 = useCallback(
    (level2: RouteConfig) => {
      const visibleTertiary = getVisibleChildren(level2);
      if (visibleTertiary.length > 0) {
        const remembered = lastVisitedByLevel2Ref.current[level2.path];
        const validRemembered = visibleTertiary.find((item) => item.path === remembered);
        const target = validRemembered ?? visibleTertiary[0];
        openRoute(target.path, target.name);
        return;
      }
      // Fallback if all children are hidden or level2 itself is a leaf
      const firstChild = level2.routes?.[0];
      if (firstChild) {
        openRoute(firstChild.path, firstChild.name);
      } else {
        openRoute(level2.path, level2.name);
      }
    },
    [openRoute]
  );

  const handleSelectTertiary = useCallback(
    (tertiary: RouteConfig) => {
      openRoute(tertiary.path, tertiary.name);
    },
    [openRoute]
  );

  return {
    ...hierarchy,
    expandedLevel1Paths,
    toggleLevel1Group,
    handleSelectLevel1Leaf,
    handleSelectLevel2,
    handleSelectTertiary,
    openRoute,
  };
}
