### Changed

- Docker editor: **Runtime** now comes before the container lists it fills,
  right under the mode field (renamed **Start from**, so the Container heading
  is not repeated) when connecting to an existing container or Compose
  service. The Existing container list shows running
  containers first and marks stopped ones **Stopped**; picking one notes that
  termiHub offers to start it when you connect. **Shell** suggests Auto, bash,
  sh, zsh and ash and still takes any typed shell (#8757).
- The starting directory and environment variables read the same on every
  connection type: Docker's "Working directory" and "Variables" are now
  **Starting directory** and **Environment variables**, with one description
  shared by local shell, WSL, Docker and SSH. Saved connections load unchanged
  (#8757).
