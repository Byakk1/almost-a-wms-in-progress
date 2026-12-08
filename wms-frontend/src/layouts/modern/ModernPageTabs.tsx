import React, { useEffect, useState } from 'react';
import { CloseOutlined, EllipsisOutlined } from '@ant-design/icons';
import { Dropdown, type MenuProps } from 'antd';
import type { DragEndEvent } from '@dnd-kit/core';
import {
  DndContext,
  PointerSensor,
  useSensor,
  useSensors,
  closestCenter,
} from '@dnd-kit/core';
import {
  SortableContext,
  arrayMove,
  horizontalListSortingStrategy,
  useSortable,
} from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import type { TabItem } from '../../store/tabs';

export interface ModernPageTabsProps {
  readonly tabs: readonly TabItem[];
  readonly activeKey: string;
  readonly onSelectTab: (key: string) => void;
  readonly onCloseTab: (key: string) => void;
  readonly onCloseOthers: (key: string) => void;
  readonly onCloseAll: () => void;
  readonly onReorderTabs: (nextTabs: TabItem[]) => void;
  readonly className?: string;
}

interface SortableTabButtonProps {
  readonly tab: TabItem;
  readonly isActive: boolean;
  readonly canClose: boolean;
  readonly onSelect: (key: string) => void;
  readonly onClose: (key: string) => void;
  readonly onContextMenu: (e: React.MouseEvent, key: string) => void;
}

const SortableTabButton: React.FC<SortableTabButtonProps> = ({
  tab,
  isActive,
  canClose,
  onSelect,
  onClose,
  onContextMenu,
}) => {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } =
    useSortable({ id: tab.key });

  const style: React.CSSProperties = {
    transform: CSS.Transform.toString(transform ? { ...transform, scaleY: 1 } : null),
    transition,
    zIndex: isDragging ? 20 : isActive ? 10 : 1,
  };

  return (
    <div
      ref={setNodeRef}
      style={style}
      {...attributes}
      {...listeners}
      role="tab"
      aria-selected={isActive}
      onClick={() => onSelect(tab.key)}
      onContextMenu={(e) => onContextMenu(e, tab.key)}
      className={`group relative h-[32px] px-3 inline-flex items-center gap-2 rounded-t-[4px] text-[12px] cursor-pointer select-none shrink-0 transition-colors ${
        isActive
          ? 'bg-wms-canvas text-wms-ink font-semibold border-x border-t-[3px] border-x-wms-border-strong border-t-wms-accent mb-[-1px] pb-[1px]'
          : 'bg-wms-surface/65 text-wms-ink-secondary hover:bg-wms-surface hover:text-wms-ink border border-wms-border mb-[2px]'
      }`}
    >
      <span
        aria-hidden="true"
        className={`h-1.5 w-1.5 rounded-full shrink-0 ${
          isActive ? 'bg-wms-accent' : 'bg-wms-border-strong group-hover:bg-wms-ink-muted'
        }`}
      />
      <span title={tab.title} className="max-w-[128px] truncate whitespace-nowrap">
        {tab.isModified && <span className="text-wms-accent mr-0.5">*</span>}
        {tab.title}
      </span>
      {canClose && (
        <button
          type="button"
          aria-label={`关闭 ${tab.title}`}
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => {
            e.stopPropagation();
            onClose(tab.key);
          }}
          className="h-4 w-4 inline-flex items-center justify-center rounded-[3px] border-0 bg-transparent text-wms-ink-muted hover:bg-wms-accent-tint hover:text-wms-accent cursor-pointer transition-colors"
        >
          <CloseOutlined className="text-[9px]" />
        </button>
      )}
    </div>
  );
};

/**
 * Layer 2 (Directly beneath TertiaryNavBar and visually merged with workspace canvas):
 * Multi-page tabs strip with distinct recessed tray surface for clear visual hierarchy.
 */
export const ModernPageTabs: React.FC<ModernPageTabsProps> = ({
  tabs,
  activeKey,
  onSelectTab,
  onCloseTab,
  onCloseOthers,
  onCloseAll,
  onReorderTabs,
  className = '',
}) => {
  const [contextMenu, setContextMenu] = useState<{
    x: number;
    y: number;
    key: string;
  } | null>(null);

  const sensors = useSensors(
    useSensor(PointerSensor, {
      activationConstraint: { distance: 5 },
    })
  );

  useEffect(() => {
    const close = () => setContextMenu(null);
    document.addEventListener('click', close);
    return () => document.removeEventListener('click', close);
  }, []);

  const handleDragEnd = ({ active, over }: DragEndEvent) => {
    if (!over || active.id === over.id) return;
    const oldIndex = tabs.findIndex((t) => t.key === active.id);
    const newIndex = tabs.findIndex((t) => t.key === over.id);
    if (oldIndex !== -1 && newIndex !== -1) {
      onReorderTabs(arrayMove([...tabs], oldIndex, newIndex));
    }
  };

  const buildMenuItems = (targetKey: string): MenuProps['items'] => [
    {
      key: 'close',
      label: '关闭当前页签',
      disabled: tabs.length <= 1,
      onClick: () => onCloseTab(targetKey),
    },
    {
      key: 'closeOthers',
      label: '关闭其他页签',
      disabled: tabs.length <= 1,
      onClick: () => onCloseOthers(targetKey),
    },
    {
      key: 'closeAll',
      label: '关闭全部页签',
      onClick: onCloseAll,
    },
  ];

  return (
    <div
      role="tablist"
      aria-label="已打开页面页签栏"
      className={`h-[38px] shrink-0 px-3 pt-1.5 flex items-end justify-between gap-2 bg-wms-tab-tray border-b border-wms-border-strong ${className}`}
    >
      <div className="flex-1 min-w-0 flex items-end gap-1.5 overflow-x-auto no-scrollbar">
        <DndContext
          sensors={sensors}
          collisionDetection={closestCenter}
          onDragEnd={handleDragEnd}
        >
          <SortableContext
            items={tabs.map((t) => t.key)}
            strategy={horizontalListSortingStrategy}
          >
            {tabs.map((tab) => (
              <SortableTabButton
                key={tab.key}
                tab={tab}
                isActive={tab.key === activeKey}
                canClose={tabs.length > 1}
                onSelect={onSelectTab}
                onClose={onCloseTab}
                onContextMenu={(e, key) => {
                  e.preventDefault();
                  setContextMenu({ x: e.clientX, y: e.clientY, key });
                }}
              />
            ))}
          </SortableContext>
        </DndContext>
      </div>

      {/* Far-Right Overflow Actions Dropdown */}
      <Dropdown
        menu={{ items: buildMenuItems(activeKey) }}
        trigger={['click']}
        placement="bottomRight"
      >
        <button
          type="button"
          aria-label="页签更多操作"
          className="h-6 w-6 mb-1.5 shrink-0 inline-flex items-center justify-center rounded-[4px] border border-wms-border-strong bg-wms-surface text-wms-ink-secondary hover:text-wms-accent hover:border-wms-accent cursor-pointer transition-colors"
        >
          <EllipsisOutlined className="text-[13px]" />
        </button>
      </Dropdown>

      {/* Right-click Context Menu */}
      {contextMenu && (
        <Dropdown
          menu={{ items: buildMenuItems(contextMenu.key) }}
          open
          trigger={['click']}
        >
          <div
            style={{
              position: 'fixed',
              top: contextMenu.y,
              left: contextMenu.x,
              width: 1,
              height: 1,
              zIndex: 9999,
            }}
          />
        </Dropdown>
      )}
    </div>
  );
};

export default ModernPageTabs;
