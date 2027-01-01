import { useLocalSearchParams } from "expo-router";
import { NameDetail } from "@/components/NameDetail";

export default function NameDetailScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  return <NameDetail nameId={Number(id)} />;
}
