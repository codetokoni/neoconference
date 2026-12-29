import 'package:flutter/material.dart';

import '../design/brand.dart';
import '../design/tokens.dart';
import 'effects_platform.dart';
import 'video_effects.dart';

/// The camera with the look being tried out, on this phone only.
///
/// It is the same picture the production path draws, from the same camera
/// frames, not an imitation: what is seen here is what "Apply" sends.
class EffectsPreview extends StatefulWidget {
  const EffectsPreview({super.key, required this.effects, required this.mirrored});

  final VideoEffects effects;

  /// The front camera is shown as in a mirror, as people expect of
  /// themselves. Others never get it mirrored.
  final bool mirrored;

  @override
  State<EffectsPreview> createState() => _EffectsPreviewState();
}

class _EffectsPreviewState extends State<EffectsPreview> {
  @override
  void initState() {
    super.initState();
    widget.effects.openPreview(this);
  }

  @override
  void dispose() {
    widget.effects.closePreview(this);
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final p = NeoTheme.of(context);
    return ListenableBuilder(
      listenable: widget.effects,
      builder: (context, _) {
        final texture = widget.effects.texture;
        final status = widget.effects.status;
        if (texture == null || !status.flowing || status.width == 0) {
          return Center(
            child: SizedBox.square(
              dimension: 28,
              child: CircularProgressIndicator(strokeWidth: 2.5, color: p.primary),
            ),
          );
        }
        return Semantics(
          image: true,
          label: 'Your preview. Only you see it.',
          child: ClipRect(
            child: FittedBox(
              fit: BoxFit.cover,
              clipBehavior: Clip.hardEdge,
              child: SizedBox(
                width: status.width.toDouble(),
                height: status.height.toDouble(),
                child: Transform.flip(flipX: widget.mirrored, child: Texture(textureId: texture)),
              ),
            ),
          ),
        );
      },
    );
  }
}

/// What is wrong and what can be done about it, in the sheet and on the
/// meeting itself.
class EffectsTroubleCard extends StatelessWidget {
  const EffectsTroubleCard({super.key, required this.effects, required this.trouble});

  final VideoEffects effects;
  final EffectsTrouble trouble;

  @override
  Widget build(BuildContext context) {
    final p = NeoTheme.of(context);
    return Container(
      padding: const EdgeInsets.fromLTRB(NeoSpace.md, NeoSpace.md, NeoSpace.md, NeoSpace.xs),
      decoration: BoxDecoration(
        // Solid underneath: on the meeting it lies over video.
        color: Color.alphaBlend(p.warning.withValues(alpha: 0.14), p.surface),
        borderRadius: BorderRadius.circular(NeoRadius.md),
        border: Border.all(color: p.warning.withValues(alpha: 0.5)),
      ),
      child: Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Semantics(
            liveRegion: true,
            child: Text(switch (trouble) {
              EffectsTrouble.person =>
                'You could not be separated from your background, so only the background is shown.',
              EffectsTrouble.face =>
                'Your face could not be followed. Touch up, makeup and lenses are left out for now.',
              EffectsTrouble.picture =>
                'That background picture could not be opened. A plain colour is used instead.',
            }, style: Theme.of(context).textTheme.bodySmall?.copyWith(color: p.text)),
          ),
          Wrap(
            children: [
              TextButton(onPressed: effects.retry, child: const Text('Try again')),
              if (trouble == EffectsTrouble.person)
                TextButton(
                  onPressed: effects.continueWithoutBackground,
                  child: const Text('Continue without background'),
                ),
            ],
          ),
        ],
      ),
    );
  }
}

/// While the camera is on and its background has failed: the person has to
/// hear of it without opening anything, because people see a background with
/// nobody in front of it. The sheet says it itself while it is open.
class EffectsNotice extends StatelessWidget {
  const EffectsNotice({super.key, required this.effects});

  final VideoEffects effects;

  @override
  Widget build(BuildContext context) => ListenableBuilder(
    listenable: effects,
    builder: (context, _) {
      final failed =
          effects.applied.needsPerson &&
          effects.status.flowing &&
          effects.status.person == PartState.failed &&
          !effects.hasDraft;
      if (!failed) return const SizedBox.shrink();
      return SafeArea(
        child: Align(
          alignment: Alignment.topCenter,
          child: Padding(
            padding: const EdgeInsets.fromLTRB(NeoSpace.lg, 56, NeoSpace.lg, 0),
            child: ConstrainedBox(
              constraints: const BoxConstraints(maxWidth: 440),
              child: Material(
                type: MaterialType.transparency,
                child: EffectsTroubleCard(effects: effects, trouble: EffectsTrouble.person),
              ),
            ),
          ),
        ),
      );
    },
  );
}
