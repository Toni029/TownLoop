import { titleTypography } from "../components/titleTypography";
import { useEffect } from "react";
import { removeAbandonedNewsletterCopies } from "../news/uploadCache";
import {AccountDeletionNotice} from '../profile/AccountDeletionNotice';
import { InboxPushProvider } from '../notifications/InboxPushProvider';
import { AppErrorBoundary } from "../monitoring/AppErrorBoundary";
import { ApprovedStartup } from "../components/ApprovedStartup";
import { View } from "react-native";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import { useReducedMotion } from "../home/hooks";
import { CommunityProvider, useCommunity } from "../lib/community";
import { PlusJakartaSans_500Medium } from "@expo-google-fonts/plus-jakarta-sans/500Medium";
import { Stack } from "expo-router";
import { SystemBars } from "../components/SystemBars";
import { SafeAreaProvider, initialWindowMetrics } from "react-native-safe-area-context";
import { SessionProvider, useSession } from "../lib/session";
import { colors } from "../components/ui";
import { useFonts } from "expo-font";
import { PlusJakartaSans_400Regular } from "@expo-google-fonts/plus-jakarta-sans/400Regular";
import { PlusJakartaSans_600SemiBold } from "@expo-google-fonts/plus-jakarta-sans/600SemiBold";
import { PlusJakartaSans_700Bold } from "@expo-google-fonts/plus-jakarta-sans/700Bold";
import { PlusJakartaSans_800ExtraBold } from "@expo-google-fonts/plus-jakarta-sans/800ExtraBold";
import { PlayfairDisplay_700Bold } from "@expo-google-fonts/playfair-display/700Bold";
import { PlayfairDisplay_900Black } from "@expo-google-fonts/playfair-display/900Black";
function Navigation({ fontsReady }: { fontsReady: boolean }) {
  const reduced = useReducedMotion();
  const { user, profile, loading, registrationInProgress } = useSession();
  const { community, ready } = useCommunity();
  return (
    <ApprovedStartup ready={(!loading || registrationInProgress) && ready && fontsReady}>
    <View style={{ flex: 1 }}>
    <AccountDeletionNotice />
    <Stack
      screenOptions={{
        headerStyle: { backgroundColor: colors.cream },
        headerTintColor: colors.ink,
        headerTitleStyle: titleTypography(),
        contentStyle: { backgroundColor: colors.cream },
        animation: reduced ? "none" : "default",
      }}
    >
      <Stack.Protected guard={!community}>
        <Stack.Screen name="communities" options={{ headerShown: false }} />
      </Stack.Protected>
      <Stack.Protected guard={!!community && (!user || registrationInProgress)}>
        <Stack.Screen name="sign-in" options={{ headerShown: false }} />
      </Stack.Protected>
      <Stack.Protected guard={!!community && !!user && !registrationInProgress && !profile?.approved}>
        <Stack.Screen name="pending" options={{ title: "Your account" }} />
      </Stack.Protected>
      <Stack.Protected guard={!!community && !!user && !registrationInProgress && !!profile?.approved}>
        <Stack.Screen name="(tabs)" options={{ headerShown: false }} />
      </Stack.Protected>
    </Stack>
    </View>
    </ApprovedStartup>
  );
}
export default function Root() {
  useEffect(() => { void removeAbandonedNewsletterCopies(); }, []);
  const [fonts, error] = useFonts({
    NunitoBold: require("../../assets/fonts/Nunito_700Bold.ttf"),
    NunitoExtraBold: require("../../assets/fonts/Nunito_800ExtraBold.ttf"),
    NewsRegular: PlusJakartaSans_400Regular,
    NewsSemi: PlusJakartaSans_600SemiBold,
    NewsBold: PlusJakartaSans_700Bold,
    NewsExtra: PlusJakartaSans_800ExtraBold,
    NewsSerif: PlayfairDisplay_700Bold,
    TicketDotrice: require("../../assets/fonts/Dotrice-Bold.otf"),
    Jakarta: PlusJakartaSans_400Regular,
    JakartaMedium: PlusJakartaSans_500Medium,
    JakartaSemi: PlusJakartaSans_600SemiBold,
    JakartaBold: PlusJakartaSans_700Bold,
    JakartaExtra: PlusJakartaSans_800ExtraBold,
    Playfair: PlayfairDisplay_700Bold,
    PlayfairBlack: PlayfairDisplay_900Black,
  });
  return (
    <GestureHandlerRootView style={{ flex: 1 }}>
    <SafeAreaProvider initialMetrics={initialWindowMetrics} style={{ backgroundColor: colors.cream }}>
      <AppErrorBoundary>
      <CommunityProvider>
        <SessionProvider>
          <InboxPushProvider>
          <SystemBars />
          <Navigation fontsReady={fonts || !!error} />
          </InboxPushProvider>
        </SessionProvider>
      </CommunityProvider>
      </AppErrorBoundary>
    </SafeAreaProvider>
    </GestureHandlerRootView>
  );
}
