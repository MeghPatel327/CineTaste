import { BrandLogo } from "@/components/BrandLogo";

export function LoadingState({ message }: { message?: string }) {
  return <BrandLogo variant="loading" message={message} />;
}
