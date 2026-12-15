// components/GroupTabs.tsx
// The row of tabs under TopBar for a menu entry that covers several screens
// (see components/roleMenu.ts): one tab per screen, then a button per pop-up
// action. Mirrors web's components/dashboard/GroupTabs.tsx.
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Pressable, ScrollView, Text, View } from 'react-native';
import type { Lang } from './i18n';
import type { NavEntry, NavLeaf } from './roleMenu';
import { GroupTabsStyles as s } from '../constants/styles';

interface Props {
  entry: NavEntry;
  activeKey: string;
  lang: Lang;
  isRtl: boolean;
  accent: string;
  badgeFor: (leaf: NavLeaf) => number;
  /** Plain sizes (e.g. "12 projects"), shown in brackets rather than as a
   *  red "needs attention" badge. */
  counts?: Record<string, number>;
  onOpen: (leaf: NavLeaf) => void;
}

export function GroupTabs({ entry, activeKey, lang, isRtl, accent, badgeFor, counts, onOpen }: Props) {
  const scrollRef = useRef<ScrollView>(null);
  const layouts = useRef<Record<string, { x: number; width: number }>>({});
  const [viewW, setViewW] = useState(0);
  const [contentW, setContentW] = useState(0);

  // Keep the open tab in view. Also what makes a right-to-left row start at
  // its first (rightmost) tab: a horizontal ScrollView always opens at x=0.
  const reveal = useCallback(() => {
    const tab = layouts.current[activeKey];
    const max = contentW - viewW;
    if (!tab || !viewW || max <= 0) return;
    const x = Math.min(Math.max(tab.x - (viewW - tab.width) / 2, 0), max);
    scrollRef.current?.scrollTo({ x, animated: false });
  }, [activeKey, contentW, viewW]);
  useEffect(() => { reveal(); }, [reveal]);

  return (
    <ScrollView
      ref={scrollRef}
      horizontal
      showsHorizontalScrollIndicator={false}
      style={s.bar}
      contentContainerStyle={[s.content, isRtl && s.rowReverse]}
      onLayout={(e) => setViewW(e.nativeEvent.layout.width)}
      onContentSizeChange={(w) => setContentW(w)}
      accessibilityLabel={entry.label[lang]}
    >
      {entry.tabs.map((leaf) => {
        if (leaf.isAction) {
          return (
            <Pressable key={leaf.key} style={s.action} onPress={() => onOpen(leaf)} accessibilityRole="button">
              <Text style={s.actionText}>{leaf.icon} {leaf.label[lang]}</Text>
            </Pressable>
          );
        }
        const active = leaf.key === activeKey;
        const badge = badgeFor(leaf);
        const count = counts?.[leaf.key] ?? 0;
        return (
          <Pressable
            key={leaf.key}
            style={[s.tab, isRtl && s.rowReverse, active && { borderBottomColor: accent }]}
            onPress={() => onOpen(leaf)}
            onLayout={(e) => {
              layouts.current[leaf.key] = e.nativeEvent.layout;
              if (active) reveal();
            }}
            accessibilityRole="tab"
            aria-selected={active}
          >
            <Text style={[s.tabText, active && { color: accent, fontWeight: '700' }]} numberOfLines={1}>
              {leaf.label[lang]}{count > 0 ? ` (${count})` : ''}
            </Text>
            {badge > 0 && (
              <View style={s.badge}><Text style={s.badgeText}>{badge > 99 ? '99+' : badge}</Text></View>
            )}
          </Pressable>
        );
      })}
    </ScrollView>
  );
}
