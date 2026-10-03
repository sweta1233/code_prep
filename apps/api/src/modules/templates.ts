import type { LanguageKey } from '@codeprep/shared';

export const codeTemplates: Record<LanguageKey, string> = {
  cpp17: `#include <bits/stdc++.h>
using namespace std;

int main() {
    ios_base::sync_with_stdio(false);

    // Write your solution here

    return 0;
}
`,
  python3: `import sys

def solve():
    # Write your solution here
    pass

if __name__ == "__main__":
    solve()
`,
  java: `import java.util.*;
import java.io.*;

public class Main {
    public static void main(String[] args) throws Exception {
        Scanner sc = new Scanner(System.in);

        // Write your solution here

    }
}
`,
};

export const monacoLanguages: Record<LanguageKey, string> = {
  cpp17: 'cpp',
  python3: 'python',
  java: 'java',
};
