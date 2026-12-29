/** Storage double whose signed URL is recognizable: `signed:<stored value>`. */
export const photoStorageStub = () => ({
  getSignedDownloadUrl: jest.fn(
    async (_bucket: unknown, value: string) => `signed:${value}`,
  ),
});
