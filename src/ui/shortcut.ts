import type Phaser from 'phaser';

/** Phaser walks the frame's entire keyboard queue on every new event. Consume each
 * shortcut once, even if it was blocked by a modal or the scene changes this frame. */
export function bindShortcut(scene: Phaser.Scene, name: string, action: (event?: KeyboardEvent) => void): void {
  scene.input.keyboard?.on(name, (event?: KeyboardEvent) => {
    // Phaser overrides stopPropagation to skip this event on later queue passes.
    event?.stopPropagation();
    if (!event?.repeat) action(event);
  });
}
