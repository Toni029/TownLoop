import { titleTypography } from "../components/titleTypography";
import { ScrollView, TextInput } from '../keyboard/KeyboardScrollView';
import { SystemBars } from "../components/SystemBars";
import Animated, { useSharedValue, useAnimatedStyle, withTiming, withSpring, runOnJS, cancelAnimation } from "react-native-reanimated";
import { Gesture, GestureDetector, GestureHandlerRootView } from "react-native-gesture-handler";
import { MotionPressable as Pressable } from "../motion/Pressable";
import {
  createContext,
  useContext,
  useEffect,
  useState,
  type PropsWithChildren,
} from "react";
import {
  KeyboardAvoidingView,
  Modal,
  Platform,

  StyleSheet,
  Text,

  View,
  type TextProps,
  type TextInputProps,
  type ViewStyle,
} from "react-native";
import { SafeAreaView, useSafeAreaInsets } from "react-native-safe-area-context";
import { LinearGradient } from "expo-linear-gradient";
import { X, type LucideIcon } from "lucide-react-native";
import { useReducedMotion } from "./hooks";
export const Theme = createContext(false);
export function usePalette() {
  return useContext(Theme)
    ? {
        ink: "#f1f5f9",
        muted: "#94a3b8",
        paper: "#0f172a",
        line: "#334155",
        green: "#34d399",
        blue: "#93c5fd",
        bg: "#020617",
      }
    : {
        ink: "#1e293b",
        muted: "#64748b",
        paper: "#ffffff",
        line: "#dbe5e9",
        green: "#047857",
        blue: "#026aa7",
        bg: "#f7f3ea",
      };
}
export function Txt({
  style,
  bold = false,
  title = false,
  ...props
}: TextProps & { bold?: boolean; title?: boolean }) {
  const dark = useContext(Theme);
  const p = usePalette();
  return (
    <Text
      {...props}
      accessibilityRole={props.accessibilityRole ?? (title ? "header" : undefined)}
      style={[
        {
          fontFamily: bold ? "JakartaBold" : "Jakarta",
          fontSize: 14,
          lineHeight: 21,
          color: p.ink,
        },
        style,
        (title || props.accessibilityRole === "header") && titleTypography(dark),
      ]}
    />
  );
}
export function Row({
  children,
  style,
}: PropsWithChildren<{ style?: ViewStyle }>) {
  return (
    <View
      style={[
        {
          flexDirection: "row",
          alignItems: "center",
          gap: 8,
          flexWrap: "wrap",
        },
        style,
      ]}
    >
      {children}
    </View>
  );
}
export function Tile({
  children,
  tone = "blue",
}: PropsWithChildren<{ tone?: "blue" | "green" | "medication" | "checklist" }>) {
  const dark = useContext(Theme);
  return (
    <LinearGradient
      start={{ x: 0, y: 0 }}
      end={{ x: 1, y: 1 }}
      colors={
        dark
          ? tone === "medication"
            ? ["#0f172af2", "#0f172ae6", "#1e293be6"]
            : ["#0f172a", "#020617"]
          : tone === "checklist"
            ? ["#fffdf8", "#fff6e9"]
          : tone === "medication"
            ? ["#f8fbfd", "#f1f6fa", "#e8f2f9"]
            : tone === "green"
              ? ["#f2f7f4", "#e8f1ec"]
              : ["#f0f6fc", "#e1edf8"]
      }
      style={{
        padding: tone === "medication" || tone === "checklist" ? 16 : 20,
        borderRadius: 30,
        boxShadow: "0px 1px 2px rgba(0,0,0,0.08)",
        borderWidth: 1,
        borderColor: dark
          ? "#1e293b"
          : tone === "checklist"
            ? "#83c9b7"
          : tone === "medication"
            ? "#cfe0ee"
            : tone === "green"
              ? "#bbdfca"
              : "#bcd6ee",
        gap: tone === "checklist" ? 8 : tone === "medication" ? 12 : 14,
      }}
    >
      {children}
    </LinearGradient>
  );
}
export function Box({
  children,
  style,
}: PropsWithChildren<{ style?: ViewStyle }>) {
  const p = usePalette();
  return (
    <View
      style={[
        {
          padding: 14,
          borderRadius: 16,
          borderWidth: 1,
          borderColor: p.line,
          backgroundColor: p.paper,
          gap: 10,
        },
        style,
      ]}
    >
      {children}
    </View>
  );
}
export function Action({
  label,
  onPress,
  icon: Icon,
  active = false,
  color,
  disabled = false,
  iconOnly = false,
  iconOnlySize = 32,
  iconSize = 16,
  large = false,
  square = false,
  borderless = false,
}: {
  label: string;
  onPress: () => void;
  icon?: LucideIcon;
  active?: boolean;
  color?: string;
  disabled?: boolean;
  iconOnly?: boolean;
  iconOnlySize?: number;
  iconSize?: number;
  large?: boolean;
  square?: boolean;
  borderless?: boolean;
}) {
  const p = usePalette();
  const tint = color || p.green;
  const fill =
    tint === p.blue ? "#026aa7" : tint === p.green ? "#047857" : tint;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled, selected: active }}
      aria-selected={active}
      aria-disabled={disabled}
      disabled={disabled}
      onPress={onPress}
      hitSlop={iconOnly ? 8 : { top: 8, bottom: 8, left: 2, right: 2 }}
      style={({ pressed }) => ({
        minWidth: iconOnly ? iconOnlySize : undefined,
        minHeight: iconOnly ? iconOnlySize : large ? 40 : active ? 24 : 26,
        paddingHorizontal: iconOnly ? 8 : large ? 16 : 12,
        paddingVertical: large ? 8 : 4,
        borderRadius: square || large ? 12 : 99,
        borderWidth: borderless || active ? 0 : 1,
        borderColor: active ? tint : p.line,
        backgroundColor: active ? fill : borderless ? "transparent" : p.paper,
        opacity: disabled ? 0.45 : pressed ? 0.7 : 1,
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "center",
        gap: 6,
        flexShrink: 1,
      })}
    >
      {Icon && <Icon size={iconSize} color={active ? "#fff" : tint} />}
      {!iconOnly && (
        <Txt
          bold
          style={{
            color: active ? "#fff" : tint,
            flexShrink: 1,
            fontSize: 12,
            lineHeight: large ? 18 : 16,
          }}
        >
          {label}
        </Txt>
      )}
    </Pressable>
  );
}
export function Input({ label, ...props }: TextInputProps & { label: string }) {
  const p = usePalette();
  return (
    <View style={{ gap: 6 }}>
      <Txt bold>{label}</Txt>
      <TextInput
        {...props}
        accessibilityLabel={label}
        placeholderTextColor={p.muted}
        style={{
          fontFamily: "Jakarta",
          fontSize: 16,
          minHeight: 50,
          borderRadius: 14,
          borderWidth: 1,
          borderColor: p.line,
          color: p.ink,
          backgroundColor: p.paper,
          padding: 12,
          textAlignVertical: props.multiline ? "top" : "center",
        }}
      />
    </View>
  );
}
export function Sheet({
  title,
  onClose,
  children,
  centered = false,
}: PropsWithChildren<{
  title: string;
  onClose: () => void;
  centered?: boolean;
}>) {
  const p = usePalette();
  const insets = useSafeAreaInsets();
  const dark = useContext(Theme);
  const reduced = useReducedMotion();
  const progress = useSharedValue(0);
  const drag = useSharedValue(0);
  const [closing, setClosing] = useState(false);
  useEffect(() => {
    progress.set(withTiming(1, { duration: reduced ? 0 : 260 }));
    return () => cancelAnimation(progress);
  }, [progress, reduced]);
  const close = () => {
    if (closing) return;
    setClosing(true);
    progress.set(withTiming(0, { duration: reduced ? 0 : 180 }, finished => {
      if (finished) runOnJS(onClose)();
    }));
  };
  const pan = Gesture.Pan().activeOffsetY(12).failOffsetX([-24, 24])
    .onUpdate(event => { drag.value = reduced ? 0 : Math.max(0, event.translationY); })
    .onEnd(event => {
      if (event.translationY > 80 || event.velocityY > 800) runOnJS(close)();
      else drag.value = withSpring(0, { damping: 26, stiffness: 280 });
    }).onFinalize((_event, success) => { if (!success) drag.value = withSpring(0); });
  const shade = useAnimatedStyle(() => ({ opacity: progress.value }));
  const movement = useAnimatedStyle(() => ({ transform: [{ translateY: reduced ? 0 : (1 - progress.value) * (centered ? 24 : 600) + drag.value }], opacity: progress.value }));
  return (
    <Modal transparent visible onRequestClose={close} statusBarTranslucent navigationBarTranslucent>
      <SystemBars dark={centered || dark} statusStyle="light" />
      <GestureHandlerRootView style={{ flex: 1 }}>
      <KeyboardAvoidingView
        behavior={Platform.OS === "ios" ? "padding" : "height"}
        style={{ flex: 1 }}
      >
        <View
          style={{
            flex: 1,
            justifyContent: centered ? "center" : "flex-end",
            padding: centered ? 12 : 0,
            paddingTop: Math.max(centered ? 12 : 0, insets.top),
          }}
        >
          <Animated.View
            style={[
              StyleSheet.absoluteFill,
              { backgroundColor: "rgba(12,10,9,.65)" }, shade,
            ]}
          >
            <Pressable
              style={{ flex: 1 }}
              accessibilityRole="button"
              accessibilityLabel="Dismiss dialog"
              onPress={close}
            />
          </Animated.View>
          <Animated.View
            accessibilityViewIsModal
            style={[movement, {
              maxHeight: "92%",
              width: "100%",
              maxWidth: centered ? 576 : 384,
              alignSelf: "center",
              borderRadius: centered ? 24 : undefined,
              borderTopLeftRadius: centered ? 24 : 32,
              borderTopRightRadius: centered ? 24 : 32,
              overflow: "hidden",
              backgroundColor: p.paper,
            }]}
          >
            <SafeAreaView
              edges={["bottom", "left", "right"]}
              style={{ flexShrink: 1 }}
            >
              {!centered && (
                <GestureDetector gesture={pan}><View
                  style={{ alignItems: "center", padding: 12 }}
                >
                  <View
                    style={{
                      width: 48,
                      height: 5,
                      borderRadius: 5,
                      backgroundColor: p.line,
                    }}
                  />
                </View></GestureDetector>
              )}
              <Row
                style={{
                  paddingHorizontal: 20,
                  paddingVertical: centered ? 20 : 0,
                  borderBottomWidth: 1,
                  borderColor: p.line,
                  justifyContent: "space-between",
                }}
              >
                <Txt
                  bold
                  accessibilityRole="header"
                  style={{ fontSize: centered ? 18 : 16, flex: 1 }}
                >
                  {title}
                </Txt>
                <Action
                  icon={X}
                  iconOnly
                  label={`Close ${title}`}
                  onPress={close}
                />
              </Row>
              <ScrollView
                keyboardDismissMode="interactive"
                keyboardShouldPersistTaps="handled"
                style={{ flexGrow: 0, flexShrink: 1 }}
                contentContainerStyle={{ padding: 20, gap: 16 }}
              >
                {children}
              </ScrollView>
            </SafeAreaView>
          </Animated.View>
        </View>
      </KeyboardAvoidingView>
      </GestureHandlerRootView>
    </Modal>
  );
}
