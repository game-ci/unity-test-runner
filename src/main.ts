import * as core from '@actions/core';
import { Action, Docker, ImageTag, Input, Output, ResultsCheck } from './model';
import { resolveEditorImage } from './model/resolve-editor-image';

export async function run() {
  try {
    Action.checkCompatibility();

    const { workspace, actionFolder } = Action;
    const {
      editorVersion,
      customImage,
      projectPath,
      customParameters,
      testMode,
      coverageOptions,
      artifactsPath,
      useHostNetwork,
      sshAgent,
      sshPublicKeysDirectoryPath,
      gitPrivateToken,
      githubToken,
      checkName,
      packageMode,
      packageName,
      scopedRegistryUrl,
      registryScopes,
      chownFilesTo,
      dockerCpuLimit,
      dockerMemoryLimit,
      dockerIsolationMode,
      unityLicensingServer,
      runAsHostUser,
      containerRegistryRepository,
      containerRegistryImageVersion,
      unitySerial,
    } = Input.getFromUser();
    const baseImage = new ImageTag({
      editorVersion,
      customImage,
      containerRegistryRepository,
      containerRegistryImageVersion: containerRegistryImageVersion || '3',
    });
    const runnerContext = Action.runnerContext();

    try {
      const image = await resolveEditorImage(baseImage.toString(), {
        customImage,
        repository: containerRegistryRepository,
        generation: containerRegistryImageVersion,
      });
      await Docker.run(image, {
        actionFolder,
        editorVersion,
        workspace,
        projectPath,
        customParameters,
        testMode,
        coverageOptions,
        artifactsPath,
        useHostNetwork,
        sshAgent,
        sshPublicKeysDirectoryPath,
        packageMode,
        packageName,
        scopedRegistryUrl,
        registryScopes,
        gitPrivateToken,
        githubToken,
        chownFilesTo,
        dockerCpuLimit,
        dockerMemoryLimit,
        dockerIsolationMode,
        unityLicensingServer,
        runAsHostUser,
        unitySerial,
        ...runnerContext,
      });
    } finally {
      await Output.setArtifactsPath(artifactsPath);
      await Output.setCoveragePath('CodeCoverage');
    }

    if (githubToken) {
      const failedTestCount = await ResultsCheck.createCheck(artifactsPath, githubToken, checkName);
      if (failedTestCount >= 1) {
        core.setFailed(`Test(s) Failed! Check '${checkName}' for details.`);
      }
    }
  } catch (error: any) {
    core.setFailed(error.message);
  }
}
