import React from 'react';

type CustomElement<T = HTMLElement> = React.DetailedHTMLProps<
  React.HTMLAttributes<T> & Record<string, unknown>,
  T
>;

declare module 'react' {
  namespace JSX {
    interface IntrinsicElements {
      'md-filled-button': CustomElement;
      'md-filled-tonal-button': CustomElement;
      'md-outlined-button': CustomElement;
      'md-text-button': CustomElement;
      'md-elevated-button': CustomElement;
      'md-icon-button': CustomElement;
      'md-fab': CustomElement;
      'md-switch': CustomElement;
      'md-chip-set': CustomElement;
      'md-filter-chip': CustomElement;
      'md-assist-chip': CustomElement;
      'md-input-chip': CustomElement;
      'md-dialog': CustomElement;
      'md-divider': CustomElement;
      'md-linear-progress': CustomElement;
      'md-circular-progress': CustomElement;
      'md-outlined-text-field': CustomElement;
      'md-filled-text-field': CustomElement;
      'md-tabs': CustomElement;
      'md-primary-tab': CustomElement;
      'md-secondary-tab': CustomElement;
      'md-ripple': CustomElement;
      'md-elevation': CustomElement;
      'md-icon': CustomElement;
    }
  }
}
