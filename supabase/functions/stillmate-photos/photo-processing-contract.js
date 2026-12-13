export const filteredPhotoContract = "stillmate-filtered-jpeg-v1";

const isSha256 = value => typeof value === "string" && /^[a-f0-9]{64}$/i.test(value);
const supportedFilters = new Set(["natural", "warm", "faded", "mono"]);

export function createFilteredPhotoReceipt(filter, sourceImageSha256, processedImageSha256) {
  if (!supportedFilters.has(filter) || !isSha256(sourceImageSha256) || !isSha256(processedImageSha256)) {
    throw new Error("Cannot confirm an invalid processed photograph.");
  }
  return {
    processing_contract: filteredPhotoContract,
    processed_image: true,
    processed_filter: filter,
    source_image_sha256: sourceImageSha256,
    processed_image_sha256: processedImageSha256,
  };
}

export function isFilteredPhotoReceipt(receipt, expected = {}) {
  return Boolean(
    receipt &&
    receipt.processing_contract === filteredPhotoContract &&
    receipt.processed_image === true &&
    supportedFilters.has(receipt.processed_filter) &&
    isSha256(receipt.source_image_sha256) &&
    isSha256(receipt.processed_image_sha256) &&
    (!expected.filter || receipt.processed_filter === expected.filter) &&
    (!expected.sourceImageSha256 ||
      receipt.source_image_sha256 === expected.sourceImageSha256) &&
    (!expected.processedImageSha256 ||
      receipt.processed_image_sha256 === expected.processedImageSha256)
  );
}
