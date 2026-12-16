import {Code} from '@astryxdesign/core/Code';
import {Grid} from '@astryxdesign/core/Grid';
import {Heading} from '@astryxdesign/core/Heading';
import {HStack} from '@astryxdesign/core/HStack';
import {Icon} from '@astryxdesign/core/Icon';
import {Text} from '@astryxdesign/core/Text';
import {VStack} from '@astryxdesign/core/VStack';
import {
  ArrowPathIcon,
  ChatBubbleLeftRightIcon,
  DocumentTextIcon,
  WindowIcon,
} from '@heroicons/react/24/outline';

const STEPS = [
  {
    icon: ChatBubbleLeftRightIcon,
    title: 'Work as usual',
    text: 'Ask your AI coding assistant, also called an agent, to help with a task.',
  },
  {
    icon: DocumentTextIcon,
    title: 'Your agent writes',
    text: 'When you finish a task, your agent writes down the next step, key decisions and open questions.',
  },
  {
    icon: WindowIcon,
    title: 'Switch tools',
    text: 'Close the chat or take the weekend off. The notes stay on your computer.',
  },
  {
    icon: ArrowPathIcon,
    title: 'Pick up again',
    text: <>Type <Code size="inherit">mental</Code> to see where you stopped. Your next agent can read the same notes.</>,
  },
];

/** Follow a project from one chat to the next. */
export function WorkCycle() {
  return (
    <VStack id="workflow" className="workflow" gap={8} width="100%">
      <Heading level={2} className="chapter-title">How it works</Heading>
      <Grid className="workflow-steps" columns={4} gap={6} width="100%">
        {STEPS.map(({icon, title, text}, index) => (
          <VStack className="beat" key={title} gap={3} hAlign="start">
            <HStack className="beat-icon" hAlign="center" vAlign="center">
              <Icon icon={icon} size="lg" color="inherit" />
            </HStack>
            <Heading level={3} className="beat-title">
              <Text className="beat-index">0{index + 1}</Text> {title}
            </Heading>
            <Text className="beat-claim">{text}</Text>
          </VStack>
        ))}
      </Grid>
    </VStack>
  );
}
