import { OfficeWall } from "./wall";
export default async function OfficeDisplay({searchParams}: {searchParams: Promise<{preview?: string}>}) {
  return <OfficeWall preview={(await searchParams).preview === "1"} />;
}
