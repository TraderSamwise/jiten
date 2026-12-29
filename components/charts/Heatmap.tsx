import React from "react";
import { View } from "react-native";
import { useColorScheme } from "nativewind";
import Svg, { Rect } from "react-native-svg";
import { shiftDay } from "@/lib/day-boundary";

interface HeatmapProps {
  /** The logical day it is now, which the last cell shows. */
  today: string;
  data: { day: string; count: number }[];
  days?: number;
  onDayPress?: (day: string) => void;
  selectedDay?: string | null;
}

/** Width of the ring around the selected day, and of the gap inside it. */
const RING = 1.5;

export function Heatmap({ today, data, days = 90, onDayPress, selectedDay }: HeatmapProps) {
  const isDark = useColorScheme().colorScheme === "dark";
  const countMap = new Map(data.map((d) => [d.day, d.count]));

  const dates: string[] = [];
  for (let i = days - 1; i >= 0; i--) dates.push(shiftDay(today, -i));

  const maxCount = Math.max(1, ...data.map((d) => d.count));

  const cellSize = 12;
  const gap = 2;
  const step = cellSize + gap;

  const startDow = new Date(`${dates[0]}T00:00:00Z`).getUTCDay(); // 0=Sun
  const totalCells = startDow + dates.length;
  const numWeeks = Math.ceil(totalCells / 7);

  const getColor = (count: number): string => {
    if (count === 0) return "#1f1f23";
    const intensity = Math.min(count / maxCount, 1);
    if (intensity < 0.25) return "#0e4429";
    if (intensity < 0.5) return "#006d32";
    if (intensity < 0.75) return "#26a641";
    return "#39d353";
  };

  const svgWidth = numWeeks * step;
  const svgHeight = 7 * step;

  return (
    <View>
      <Svg width={svgWidth} height={svgHeight}>
        {dates.map((dayStr, i) => {
          const count = countMap.get(dayStr) ?? 0;
          const col = Math.floor((i + startDow) / 7);
          const row = (i + startDow) % 7;
          const isSelected = selectedDay === dayStr;
          const onPress = onDayPress ? () => onDayPress(dayStr) : undefined;
          return (
            <React.Fragment key={dayStr}>
              <Rect
                x={col * step}
                y={row * step}
                width={cellSize}
                height={cellSize}
                rx={2}
                fill={getColor(count)}
                onPress={onPress}
                stroke={isSelected ? (isDark ? "#ffffff" : "#09090b") : undefined}
                strokeWidth={isSelected ? RING : 0}
              />
              {/* The page shows between ring and day, as a dark ring is lost on a dark day. */}
              {isSelected && (
                <Rect
                  x={col * step + RING}
                  y={row * step + RING}
                  width={cellSize - 2 * RING}
                  height={cellSize - 2 * RING}
                  rx={1}
                  fill="none"
                  onPress={onPress}
                  stroke={isDark ? "#09090b" : "#ffffff"}
                  strokeWidth={RING}
                />
              )}
            </React.Fragment>
          );
        })}
      </Svg>
    </View>
  );
}
